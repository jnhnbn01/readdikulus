#import <Foundation/Foundation.h>
#import <PDFKit/PDFKit.h>
#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#include <math.h>
#include <stddef.h>
#include <stdint.h>

typedef void (*OpenPaperPageCb)(void *ctx, double width, double height);
typedef void (*OpenPaperGlyphCb)(
    void *ctx,
    double x,
    double y,
    double end_x,
    double size,
    const char *text_utf8,
    size_t text_len
);
typedef void (*OpenPaperSpaceCb)(void *ctx);
typedef void (*OpenPaperTextCb)(void *ctx, const char *text_utf8, size_t text_len);
typedef void (*OpenPaperBytesCb)(void *ctx, const uint8_t *bytes, size_t len);

static double font_size_at(
    NSAttributedString *attr,
    NSUInteger attrLen,
    NSUInteger idx,
    NSRange *cachedRange,
    double *cachedSize
) {
    if (attrLen == 0 || idx >= attrLen) {
        return 0.0;
    }
    if (!NSLocationInRange(idx, *cachedRange)) {
        NSFont *font = [attr attribute:NSFontAttributeName
                               atIndex:idx
                        effectiveRange:cachedRange];
        *cachedSize = (font != nil) ? font.pointSize : 0.0;
    }
    return *cachedSize;
}

/// Where the character(s) at `seq` are drawn. `characterBoundsAtIndex:` counts characters differently
/// from `string` (about one more a line), so its boxes belong to other characters; a selection uses
/// the indexes of `string`.
static CGRect bounds_of_sequence(PDFPage *page, NSRange seq) {
    PDFSelection *sel = [page selectionForRange:seq];
    if (sel == nil) {
        return CGRectZero;
    }
    CGRect box = [sel boundsForPage:page];
    // One letter of a ligature selects all of it: give each letter its share of the width.
    if ([sel numberOfTextRangesOnPage:page] == 1) {
        NSRange got = [sel rangeAtIndex:0 onPage:page];
        if (got.length > seq.length && got.length <= 4 && got.location <= seq.location
            && NSMaxRange(seq) <= NSMaxRange(got)) {
            double part = box.size.width / (double)got.length;
            box.origin.x += part * (double)(seq.location - got.location);
            box.size.width = part * (double)seq.length;
        }
    }
    return box;
}

static void emit_range_glyphs(
    PDFPage *page,
    NSString *str,
    NSAttributedString *attr,
    NSUInteger attrLen,
    NSRange range,
    double originX,
    double originY,
    double height,
    BOOL useLineY,
    double lineY,
    double lineFontSize,
    NSCharacterSet *ws,
    NSCharacterSet *ctrl,
    void *ctx,
    OpenPaperGlyphCb glyph_cb,
    OpenPaperSpaceCb space_cb
) {
    NSUInteger strLen = str.length;
    if (range.location >= strLen || range.length == 0) {
        return;
    }
    NSUInteger rangeEnd = MIN(NSMaxRange(range), strLen);
    NSRange cachedRange = NSMakeRange(0, 0);
    double cachedSize = 0.0;
    BOOL sawSpace = NO;
    double prevEndX = -1e9;
    BOOL emittedAny = NO;

    NSUInteger i = range.location;
    while (i < rangeEnd) {
        NSRange seq = [str rangeOfComposedCharacterSequenceAtIndex:i];
        if (seq.length == 0) {
            i += 1;
            continue;
        }
        unichar first = [str characterAtIndex:seq.location];
        if ([ws characterIsMember:first]) {
            sawSpace = YES;
            if (emittedAny && space_cb != NULL) {
                space_cb(ctx);
            }
            i = NSMaxRange(seq);
            continue;
        }
        if ([ctrl characterIsMember:first]) {
            i = NSMaxRange(seq);
            continue;
        }

        CGRect bounds = bounds_of_sequence(page, seq);
        if (!(bounds.size.width > 0.0 || bounds.size.height > 0.0)) {
            i = NSMaxRange(seq);
            continue;
        }

        double fontSize = font_size_at(attr, attrLen, seq.location, &cachedRange, &cachedSize);
        if (!(fontSize >= 1.0 && fontSize < 200.0)) {
            fontSize = useLineY && lineFontSize >= 1.0 ? lineFontSize : bounds.size.height;
        }
        if (!(fontSize >= 1.0 && fontSize < 200.0)) {
            i = NSMaxRange(seq);
            continue;
        }

        double x = bounds.origin.x - originX;
        double w = bounds.size.width > 0.0 ? bounds.size.width : 0.4 * fontSize;
        if (sawSpace && emittedAny && x < prevEndX + 0.14 * fontSize) {
            // Keep explicit word boundaries intact even when PDFKit pads adjacent glyph boxes.
            x = prevEndX + 0.14 * fontSize;
        }
        double endX = x + w;

        // Share one stable baseline per visual line for normal-sized characters so descenders
        // (g, p, y) never jitter lines or trigger false subscripts. True smaller scripts keep
        // their own y position so x_i / 2^n still render as math.
        double charY = height - (bounds.origin.y - originY + 0.18 * fontSize);
        double y = (useLineY && lineFontSize >= 1.0 && fontSize >= 0.82 * lineFontSize)
            ? lineY
            : charY;

        char buf[64];
        NSUInteger used = 0;
        BOOL ok = [str getBytes:buf
                      maxLength:sizeof(buf)
                     usedLength:&used
                       encoding:NSUTF8StringEncoding
                        options:0
                          range:seq
                 remainingRange:NULL];
        if (ok && used > 0) {
            glyph_cb(ctx, x, y, endX, fontSize, buf, used);
            prevEndX = endX;
            emittedAny = YES;
            sawSpace = NO;
        }
        i = NSMaxRange(seq);
    }
}

/// Fast first-page plain text lookup (e.g., to detect `arXiv:YYYY.NNNNN` on page 1 in ~5 ms).
int openpaper_pdfkit_first_page_text(
    const uint8_t *bytes,
    size_t len,
    void *ctx,
    OpenPaperTextCb text_cb
) {
    if (bytes == NULL || len == 0 || text_cb == NULL) {
        return 0;
    }
    @autoreleasepool {
        NSData *data = [NSData dataWithBytesNoCopy:(void *)bytes length:len freeWhenDone:NO];
        if (data == nil) {
            return 0;
        }
        PDFDocument *doc = [[PDFDocument alloc] initWithData:data];
        if (doc == nil) {
            return 0;
        }
        if (doc.isLocked && ![doc unlockWithPassword:@""]) {
            return 0;
        }
        if (doc.pageCount == 0) {
            return 0;
        }
        PDFPage *page = [doc pageAtIndex:0];
        NSString *str = page != nil ? [page string] : nil;
        if (str == nil || str.length == 0) {
            return 0;
        }
        const char *utf8 = [str UTF8String];
        if (utf8 == NULL) {
            return 0;
        }
        text_cb(ctx, utf8, strlen(utf8));
        return 1;
    }
}

/// Extracts per-page glyphs (in top-down coordinates matching `layout::Glyph`) and plain text
/// from PDF bytes using Apple's native PDFKit framework.
/// Returns 1 on success, 0 if the document could not be opened or unlocked.
int openpaper_pdfkit_extract(
    const uint8_t *bytes,
    size_t len,
    void *ctx,
    OpenPaperPageCb page_cb,
    OpenPaperGlyphCb glyph_cb,
    OpenPaperSpaceCb space_cb,
    OpenPaperTextCb text_cb
) {
    if (bytes == NULL || len == 0) {
        return 0;
    }
    @autoreleasepool {
        NSData *data = [NSData dataWithBytesNoCopy:(void *)bytes length:len freeWhenDone:NO];
        if (data == nil) {
            return 0;
        }
        PDFDocument *doc = [[PDFDocument alloc] initWithData:data];
        if (doc == nil) {
            return 0;
        }
        if (doc.isLocked) {
            if (![doc unlockWithPassword:@""]) {
                return 0;
            }
        }
        NSUInteger pageCount = doc.pageCount;
        if (pageCount == 0) {
            return 0;
        }
        NSCharacterSet *ws = [NSCharacterSet whitespaceAndNewlineCharacterSet];
        NSCharacterSet *ctrl = [NSCharacterSet controlCharacterSet];

        for (NSUInteger p = 0; p < pageCount; p++) {
            @autoreleasepool {
                PDFPage *page = [doc pageAtIndex:p];
                if (page == nil) {
                    continue;
                }
                CGRect media = [page boundsForBox:kPDFDisplayBoxMediaBox];
                double width = media.size.width > 0.0 ? media.size.width : 612.0;
                double height = media.size.height > 0.0 ? media.size.height : 792.0;
                double originX = media.origin.x;
                double originY = media.origin.y;
                if (page_cb != NULL) {
                    page_cb(ctx, width, height);
                }

                NSString *str = [page string];
                if (str == nil || str.length == 0) {
                    continue;
                }
                if (text_cb != NULL) {
                    const char *utf8Page = [str UTF8String];
                    if (utf8Page != NULL) {
                        text_cb(ctx, utf8Page, strlen(utf8Page));
                    }
                }
                if (glyph_cb == NULL) {
                    continue;
                }

                NSAttributedString *attr = [page attributedString];
                NSUInteger attrLen = attr != nil ? attr.length : 0;

                PDFSelection *fullSel = [page selectionForRange:NSMakeRange(0, str.length)];
                NSArray<PDFSelection *> *lineSels = fullSel != nil ? [fullSel selectionsByLine] : nil;

                if (lineSels != nil && lineSels.count > 0) {
                    for (PDFSelection *lineSel in lineSels) {
                        NSString *lineStr = [lineSel string];
                        if (lineStr == nil) {
                            continue;
                        }
                        NSString *trimmed = [lineStr stringByTrimmingCharactersInSet:ws];
                        if (trimmed.length == 0) {
                            continue;
                        }
                        CGRect lineBox = [lineSel boundsForPage:page];
                        // Drop vertical rotated stamps in the outer page margins (e.g., arXiv
                        // left-margin watermark) that would otherwise corrupt gutter detection,
                        // without dropping body text on rotated/landscape pages.
                        BOOL inMargin = (lineBox.origin.x < originX + 0.14 * width) ||
                            (CGRectGetMaxX(lineBox) > originX + 0.86 * width);
                        if (inMargin &&
                            trimmed.length >= 4 &&
                            lineBox.size.width > 0.0 &&
                            lineBox.size.height > 2.2 * lineBox.size.width) {
                            continue;
                        }

                        NSUInteger nRanges = [lineSel numberOfTextRangesOnPage:page];
                        if (nRanges == 0) {
                            continue;
                        }

                        // Find the dominant font size on this line from the attributed string.
                        double lineFontSize = 0.0;
                        NSRange cachedRange = NSMakeRange(0, 0);
                        double cachedSize = 0.0;
                        double sizeSum = 0.0;
                        NSUInteger sizeCount = 0;
                        for (NSUInteger r = 0; r < nRanges; r++) {
                            NSRange rng = [lineSel rangeAtIndex:r onPage:page];
                            NSUInteger end = MIN(NSMaxRange(rng), str.length);
                            for (NSUInteger k = rng.location; k < end; k++) {
                                unichar ch = [str characterAtIndex:k];
                                if ([ws characterIsMember:ch] || [ctrl characterIsMember:ch]) {
                                    continue;
                                }
                                double fs = font_size_at(attr, attrLen, k, &cachedRange, &cachedSize);
                                if (fs >= 1.0 && fs < 200.0) {
                                    sizeSum += fs;
                                    sizeCount += 1;
                                    if (sizeCount >= 24) {
                                        break;
                                    }
                                }
                            }
                            if (sizeCount >= 24) {
                                break;
                            }
                        }
                        if (sizeCount > 0) {
                            lineFontSize = sizeSum / (double)sizeCount;
                        } else if (lineBox.size.height >= 1.0 && lineBox.size.height < 200.0) {
                            lineFontSize = lineBox.size.height * 0.85;
                        }
                        double lineY = height - (lineBox.origin.y - originY + 0.18 * lineFontSize);

                        for (NSUInteger r = 0; r < nRanges; r++) {
                            NSRange rng = [lineSel rangeAtIndex:r onPage:page];
                            emit_range_glyphs(
                                page, str, attr, attrLen, rng,
                                originX, originY, height,
                                YES, lineY, lineFontSize,
                                ws, ctrl, ctx, glyph_cb, space_cb
                            );
                        }
                    }
                } else {
                    emit_range_glyphs(
                        page, str, attr, attrLen, NSMakeRange(0, str.length),
                        originX, originY, height,
                        NO, 0.0, 0.0,
                        ws, ctrl, ctx, glyph_cb, space_cb
                    );
                }
            }
        }
        return 1;
    }
}

/// Opens a PDF for [`openpaper_pdfkit_render_crop`]. `pdf_bytes` must outlive the document, which
/// `openpaper_pdfkit_close` frees.
void *openpaper_pdfkit_open(const uint8_t *pdf_bytes, size_t pdf_len) {
    if (pdf_bytes == NULL || pdf_len == 0) {
        return NULL;
    }
    @autoreleasepool {
        NSData *data = [NSData dataWithBytesNoCopy:(void *)pdf_bytes length:pdf_len freeWhenDone:NO];
        PDFDocument *doc = data ? [[PDFDocument alloc] initWithData:data] : nil;
        if (!doc || (doc.isLocked && ![doc unlockWithPassword:@""])) return NULL;
        return (void *)CFBridgingRetain(doc);
    }
}

void openpaper_pdfkit_close(void *doc) {
    if (doc != NULL) {
        CFRelease(doc);
    }
}

/// The box a page's coordinates are in: left, bottom, width, height. Returns 0 for a page that is shown turned.
int openpaper_pdfkit_page_box(void *document, size_t page_index, double out[4]) {
    if (document == NULL) return 0;
    @autoreleasepool {
        PDFDocument *doc = (__bridge PDFDocument *)document;
        PDFPage *page = page_index < doc.pageCount ? [doc pageAtIndex:page_index] : nil;
        if (!page || page.rotation % 360 != 0) return 0;
        CGRect media = [page boundsForBox:kPDFDisplayBoxMediaBox];
        out[0] = media.origin.x;
        out[1] = media.origin.y;
        out[2] = media.size.width;
        out[3] = media.size.height;
        return 1;
    }
}

/// A whole page as it is shown, `width` pixels wide, as JPEG: what the window shows until it has drawn the page itself. Returns 0 for a page
/// that is shown turned.
int openpaper_pdfkit_page_picture(void *document, size_t page_index, double width, void *ctx, OpenPaperBytesCb bytes_cb) {
    if (document == NULL || bytes_cb == NULL) return 0;
    @autoreleasepool {
        PDFDocument *doc = (__bridge PDFDocument *)document;
        PDFPage *page = page_index < doc.pageCount ? [doc pageAtIndex:page_index] : nil;
        if (!page || page.rotation % 360 != 0) return 0;
        CGRect box = CGRectIntersection([page boundsForBox:kPDFDisplayBoxCropBox], [page boundsForBox:kPDFDisplayBoxMediaBox]);
        if (!(box.size.width > 20.0 && box.size.height > 20.0)) return 0;
        double scale = width / box.size.width;
        size_t w = (size_t)round(width), h = (size_t)round(box.size.height * scale);
        if (w < 24 || h < 24 || h > w * 6) return 0;
        CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef c = CGBitmapContextCreate(NULL, w, h, 8, 0, rgb, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
        CGColorSpaceRelease(rgb);
        if (!c) return 0;
        CGContextSetRGBFillColor(c, 1, 1, 1, 1);
        CGContextFillRect(c, CGRectMake(0, 0, w, h));
        CGContextSetInterpolationQuality(c, kCGInterpolationLow);
        CGContextScaleCTM(c, scale, scale);
        CGContextTranslateCTM(c, -box.origin.x, -box.origin.y);
        CGContextClipToRect(c, box);
        CGContextDrawPDFPage(c, page.pageRef);
        CGImageRef image = CGBitmapContextCreateImage(c);
        CGContextRelease(c);
        if (!image) return 0;
        NSMutableData *jpeg = [NSMutableData data];
        int ok = 0;
        CGImageDestinationRef to = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)jpeg, CFSTR("public.jpeg"), 1, NULL);
        if (to) {
            CGImageDestinationAddImage(to, image, (__bridge CFDictionaryRef)@{(id)kCGImageDestinationLossyCompressionQuality: @0.7});
            ok = CGImageDestinationFinalize(to) ? 1 : 0;
            CFRelease(to);
        }
        CGImageRelease(image);
        if (ok) bytes_cb(ctx, jpeg.bytes, jpeg.length);
        return ok;
    }
}

/// Renders a top-down crop rectangle `(crop_x, crop_y, crop_w, crop_h)` in PDF points from
/// `page_index` of an opened PDF at `scale` DPI factor, trims excess pure-white outer margins,
/// encodes it (PNG when `png` is set, else JPEG), and delivers the bytes to `bytes_cb`. Returns 1
/// on success, 0 on failure or if the cropped region is blank.
int openpaper_pdfkit_render_crop(
    void *document,
    int png,
    size_t page_index,
    double crop_x,
    double crop_y,
    double crop_w,
    double crop_h,
    double scale,
    void *ctx,
    OpenPaperBytesCb bytes_cb
) {
    if (document == NULL || bytes_cb == NULL) {
        return 0;
    }
    if (!(crop_w >= 8.0 && crop_h >= 8.0 && scale > 0.2)) {
        return 0;
    }
    @autoreleasepool {
        PDFDocument *doc = (__bridge PDFDocument *)document;
        if (page_index >= doc.pageCount) return 0;
        PDFPage *page = [doc pageAtIndex:page_index];
        if (!page) return 0;

        CGRect media = [page boundsForBox:kPDFDisplayBoxMediaBox];
        double pw = media.size.width;
        double ph = media.size.height;
        if (!(pw > 20.0 && ph > 20.0)) return 0;

        double x0 = fmax(0.0, fmin(crop_x, pw - 8.0));
        double y0 = fmax(0.0, fmin(crop_y, ph - 8.0));
        double cw = fmin(crop_w, pw - x0);
        double ch = fmin(crop_h, ph - y0);
        if (!(cw >= 8.0 && ch >= 8.0)) return 0;

        double maxDim = fmax(cw, ch);
        double effScale = scale;
        if (maxDim * effScale > 2200.0) {
            effScale = 2200.0 / maxDim;
        }
        NSInteger pxW = (NSInteger)ceil(cw * effScale);
        NSInteger pxH = (NSInteger)ceil(ch * effScale);
        if (pxW < 24 || pxH < 24) return 0;

        NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
            initWithBitmapDataPlanes:NULL
                          pixelsWide:pxW
                          pixelsHigh:pxH
                       bitsPerSample:8
                     samplesPerPixel:4
                            hasAlpha:YES
                            isPlanar:NO
                      colorSpaceName:NSCalibratedRGBColorSpace
                         bytesPerRow:pxW * 4
                        bitsPerPixel:32];
        if (!rep) return 0;

        NSGraphicsContext *gctx = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
        if (!gctx) return 0;
        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:gctx];
        [[NSColor whiteColor] setFill];
        NSRectFill(NSMakeRect(0, 0, (CGFloat)pxW, (CGFloat)pxH));

        CGContextRef cg = gctx.CGContext;
        CGContextSetInterpolationQuality(cg, kCGInterpolationHigh);
        CGContextSaveGState(cg);
        CGContextScaleCTM(cg, effScale, effScale);
        double pdfBottom = media.origin.y + (ph - (y0 + ch));
        CGContextTranslateCTM(cg, -(media.origin.x + x0), -pdfBottom);
        [page drawWithBox:kPDFDisplayBoxMediaBox toContext:cg];
        CGContextRestoreGState(cg);
        [gctx flushGraphics];
        [NSGraphicsContext restoreGraphicsState];

        // Scan pixels to auto-trim pure white outer borders and reject blank crops.
        const uint8_t *buf = rep.bitmapData;
        NSInteger bpr = rep.bytesPerRow;
        if (!buf) return 0;
        NSInteger minX = pxW, maxX = -1, minY = pxH, maxY = -1;
        NSInteger nonWhite = 0;
        for (NSInteger py = 0; py < pxH; py++) {
            const uint8_t *row = buf + py * bpr;
            for (NSInteger px = 0; px < pxW; px++) {
                const uint8_t *p = row + px * 4;
                if (p[0] < 246 || p[1] < 246 || p[2] < 246) {
                    nonWhite++;
                    if (px < minX) minX = px;
                    if (px > maxX) maxX = px;
                    if (py < minY) minY = py;
                    if (py > maxY) maxY = py;
                }
            }
        }
        if (nonWhite < 60 || maxX <= minX || maxY <= minY) {
            return 0;
        }

        NSInteger pad = 12;
        NSInteger tx0 = MAX(0, minX - pad);
        NSInteger ty0 = MAX(0, minY - pad);
        NSInteger tx1 = MIN(pxW - 1, maxX + pad);
        NSInteger ty1 = MIN(pxH - 1, maxY + pad);
        NSInteger tw = tx1 - tx0 + 1;
        NSInteger th = ty1 - ty0 + 1;

        NSBitmapImageRep *outRep = rep;
        if (tw >= 24 && th >= 24 && (tw < pxW - 8 || th < pxH - 8)) {
            NSBitmapImageRep *trimmed = [[NSBitmapImageRep alloc]
                initWithBitmapDataPlanes:NULL
                              pixelsWide:tw
                              pixelsHigh:th
                           bitsPerSample:8
                         samplesPerPixel:4
                                hasAlpha:YES
                                isPlanar:NO
                          colorSpaceName:NSCalibratedRGBColorSpace
                             bytesPerRow:tw * 4
                            bitsPerPixel:32];
            if (trimmed && trimmed.bitmapData) {
                uint8_t *dst = trimmed.bitmapData;
                NSInteger dstBpr = trimmed.bytesPerRow;
                for (NSInteger y = 0; y < th; y++) {
                    memcpy(dst + y * dstBpr, buf + (ty0 + y) * bpr + tx0 * 4, (size_t)(tw * 4));
                }
                outRep = trimmed;
            }
        }

        NSData *jpeg = png
            ? [outRep representationUsingType:NSBitmapImageFileTypePNG properties:@{}]
            : [outRep representationUsingType:NSBitmapImageFileTypeJPEG
                                   properties:@{ NSImageCompressionFactor: @(0.90) }];
        if (!jpeg || jpeg.length == 0) return 0;
        bytes_cb(ctx, (const uint8_t *)jpeg.bytes, (size_t)jpeg.length);
        return 1;
    }
}

/// The picture with its longer side at most `most` pixels, as PNG. 0 when it can't be read. ImageIO makes it smaller while it reads, without
/// first unfolding all of it.
int openpaper_shrink_picture(const uint8_t *bytes, size_t len, size_t most, void *ctx, OpenPaperBytesCb bytes_cb) {
    if (!bytes || !len || !bytes_cb) return 0;
    int ok = 0;
    @autoreleasepool {
        NSData *data = [NSData dataWithBytesNoCopy:(void *)bytes length:len freeWhenDone:NO];
        CGImageSourceRef from = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
        if (!from) return 0;
        NSDictionary *how = @{
            (id)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
            (id)kCGImageSourceCreateThumbnailWithTransform: @YES,
            (id)kCGImageSourceShouldCache: @NO,
            (id)kCGImageSourceThumbnailMaxPixelSize: @(most),
        };
        CGImageRef small = CGImageSourceCreateThumbnailAtIndex(from, 0, (__bridge CFDictionaryRef)how);
        CFRelease(from);
        if (!small) return 0;
        NSMutableData *png = [NSMutableData data];
        CGImageDestinationRef to = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)png, CFSTR("public.png"), 1, NULL);
        if (to) {
            CGImageDestinationAddImage(to, small, NULL);
            ok = CGImageDestinationFinalize(to) ? 1 : 0;
            CFRelease(to);
        }
        CGImageRelease(small);
        if (ok) bytes_cb(ctx, png.bytes, png.length);
    }
    return ok;
}
