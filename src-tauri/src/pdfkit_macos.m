#import <Foundation/Foundation.h>
#import <PDFKit/PDFKit.h>
#import <AppKit/AppKit.h>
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

        CGRect bounds = [page characterBoundsAtIndex:seq.location];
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

// ---- Embedded native macOS PDFView (Apple PDFKit / Preview.app engine) ----------------------

static NSString *const kReaddikulusPdfViewId = @"ReaddikulusNativePdfView";

static PDFView *find_embedded_pdfview(NSView *content) {
    if (!content) return nil;
    for (NSView *sub in content.subviews) {
        if ([sub.identifier isEqualToString:kReaddikulusPdfViewId] && [sub isKindOfClass:[PDFView class]]) {
            return (PDFView *)sub;
        }
    }
    return nil;
}

static NSRect dom_rect_to_nsrect(NSView *content, double x, double y, double w, double h) {
    CGFloat cw = fmax(0.0, (CGFloat)w);
    CGFloat ch = fmax(0.0, (CGFloat)h);
    CGFloat cx = (CGFloat)x;
    CGFloat winH = content.bounds.size.height;
    CGFloat cy = content.isFlipped ? (CGFloat)y : (winH - (CGFloat)y - ch);
    return NSMakeRect(cx, cy, cw, ch);
}

static NSColor *pdfview_bg_color(int dark) {
    if (dark) {
        return [NSColor colorWithSRGBRed:0.11 green:0.115 blue:0.125 alpha:1.0];
    }
    return [NSColor colorWithSRGBRed:0.935 green:0.94 blue:0.95 alpha:1.0];
}

/// Embeds or updates an Apple PDFKit PDFView directly inside the Tauri NSWindow.
/// Must be called on the macOS main thread. Returns the document page count, or 0 on error.
int openpaper_pdfview_open(
    void *ns_window_ptr,
    const char *path_utf8,
    double x,
    double y,
    double w,
    double h,
    int dark
) {
    if (!ns_window_ptr || !path_utf8) return 0;
    @autoreleasepool {
        NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
        NSView *content = win.contentView;
        if (!content) return 0;

        NSString *path = [NSString stringWithUTF8String:path_utf8];
        if (!path || path.length == 0) return 0;
        NSURL *url = [NSURL fileURLWithPath:path];
        PDFDocument *doc = [[PDFDocument alloc] initWithURL:url];
        if (!doc) return 0;
        if (doc.isLocked && ![doc unlockWithPassword:@""]) return 0;
        NSUInteger count = doc.pageCount;
        if (count == 0) return 0;

        PDFView *pdfView = find_embedded_pdfview(content);
        if (!pdfView) {
            pdfView = [[PDFView alloc] initWithFrame:dom_rect_to_nsrect(content, x, y, w, h)];
            pdfView.identifier = kReaddikulusPdfViewId;
            pdfView.displayMode = kPDFDisplaySinglePageContinuous;
            pdfView.displaysPageBreaks = YES;
            pdfView.pageBreakMargins = NSEdgeInsetsMake(10.0, 14.0, 10.0, 14.0);
            pdfView.displayBox = kPDFDisplayBoxCropBox;
            pdfView.interpolationQuality = kPDFInterpolationQualityHigh;
            pdfView.wantsLayer = YES;
            if (pdfView.layer) {
                pdfView.layer.cornerRadius = 10.0;
                pdfView.layer.masksToBounds = YES;
            }
            [content addSubview:pdfView positioned:NSWindowAbove relativeTo:nil];
        }

        pdfView.backgroundColor = pdfview_bg_color(dark);
        pdfView.frame = dom_rect_to_nsrect(content, x, y, w, h);
        pdfView.document = doc;
        pdfView.autoScales = YES;
        pdfView.hidden = (w < 20.0 || h < 20.0);
        return (int)count;
    }
}

/// Repositions, hides/shows, and re-themes the embedded native PDFView. Must run on main thread.
void openpaper_pdfview_set_frame(
    void *ns_window_ptr,
    double x,
    double y,
    double w,
    double h,
    int hidden,
    int dark
) {
    if (!ns_window_ptr) return;
    @autoreleasepool {
        NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
        PDFView *pdfView = find_embedded_pdfview(win.contentView);
        if (!pdfView) return;
        pdfView.backgroundColor = pdfview_bg_color(dark);
        if (hidden || w < 20.0 || h < 20.0) {
            pdfView.hidden = YES;
            return;
        }
        pdfView.frame = dom_rect_to_nsrect(win.contentView, x, y, w, h);
        pdfView.hidden = NO;
    }
}

/// Adjusts zoom on the embedded native PDFView: +1 zoom in, -1 zoom out, 0 fit-to-width.
void openpaper_pdfview_zoom(void *ns_window_ptr, int action) {
    if (!ns_window_ptr) return;
    @autoreleasepool {
        NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
        PDFView *pdfView = find_embedded_pdfview(win.contentView);
        if (!pdfView) return;
        if (action == 0) {
            pdfView.autoScales = YES;
        } else if (action > 0) {
            pdfView.autoScales = NO;
            [pdfView zoomIn:nil];
        } else {
            pdfView.autoScales = NO;
            [pdfView zoomOut:nil];
        }
    }
}

/// Closes and removes the embedded native PDFView from the window. Must run on main thread.
void openpaper_pdfview_close(void *ns_window_ptr) {
    if (!ns_window_ptr) return;
    @autoreleasepool {
        NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
        PDFView *pdfView = find_embedded_pdfview(win.contentView);
        if (!pdfView) return;
        pdfView.document = nil;
        [pdfView removeFromSuperview];
    }
}

static NSColor *color_from_hex(NSString *hex, CGFloat alpha) {
    unsigned int rgb = 0xffd400;
    if (hex && hex.length == 7 && [hex hasPrefix:@"#"]) {
        NSScanner *sc = [NSScanner scannerWithString:[hex substringFromIndex:1]];
        [sc scanHexInt:&rgb];
    }
    CGFloat r = ((rgb >> 16) & 0xff) / 255.0;
    CGFloat g = ((rgb >> 8) & 0xff) / 255.0;
    CGFloat b = (rgb & 0xff) / 255.0;
    return [NSColor colorWithSRGBRed:r green:g blue:b alpha:alpha];
}

/// Reads the active text selection from the embedded native PDFView as JSON:
/// `{"text":"...","pageIndex":0,"pageLabel":"1","rects":[[x0,y0,x1,y1],...]}`.
/// Must run on the macOS main thread.
int openpaper_pdfview_get_selection(
    void *ns_window_ptr,
    int clear_after,
    void *ctx,
    OpenPaperTextCb text_cb
) {
    if (!ns_window_ptr || !text_cb) return 0;
    @autoreleasepool {
        NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
        PDFView *pdfView = find_embedded_pdfview(win.contentView);
        if (!pdfView || !pdfView.document) return 0;
        PDFSelection *sel = pdfView.currentSelection;
        if (!sel) return 0;
        NSString *text = [[sel string] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (!text || text.length == 0) return 0;
        NSArray<PDFPage *> *pages = sel.pages;
        if (!pages || pages.count == 0) return 0;
        PDFPage *firstPage = pages[0];
        NSUInteger pageIdx = [pdfView.document indexForPage:firstPage];
        if (pageIdx == NSNotFound) return 0;
        NSString *pageLabel = firstPage.label ?: [NSString stringWithFormat:@"%lu", (unsigned long)(pageIdx + 1)];

        NSMutableArray *rects = [NSMutableArray array];
        NSArray<PDFSelection *> *lines = [sel selectionsByLine];
        if (lines && lines.count > 0) {
            for (PDFSelection *line in lines) {
                if (![line.pages containsObject:firstPage]) continue;
                CGRect b = [line boundsForPage:firstPage];
                if (b.size.width > 0.5 && b.size.height > 0.5) {
                    [rects addObject:@[
                        @(b.origin.x),
                        @(b.origin.y),
                        @(b.origin.x + b.size.width),
                        @(b.origin.y + b.size.height)
                    ]];
                }
            }
        }
        if (rects.count == 0) {
            CGRect b = [sel boundsForPage:firstPage];
            if (b.size.width > 0.5 && b.size.height > 0.5) {
                [rects addObject:@[
                    @(b.origin.x),
                    @(b.origin.y),
                    @(b.origin.x + b.size.width),
                    @(b.origin.y + b.size.height)
                ]];
            }
        }

        // A selection that runs onto the next page: keep that page's lines too, so the highlight
        // covers only the selected text there instead of being cut off at the page break.
        NSMutableArray *nextRects = [NSMutableArray array];
        if (pages.count >= 2 && lines) {
            PDFPage *nextPage = pages[1];
            if ([pdfView.document indexForPage:nextPage] == pageIdx + 1) {
                for (PDFSelection *line in lines) {
                    if (![line.pages containsObject:nextPage] || [line.pages containsObject:firstPage]) continue;
                    CGRect b = [line boundsForPage:nextPage];
                    if (b.size.width > 0.5 && b.size.height > 0.5) {
                        [nextRects addObject:@[
                            @(b.origin.x),
                            @(b.origin.y),
                            @(b.origin.x + b.size.width),
                            @(b.origin.y + b.size.height)
                        ]];
                    }
                }
            }
        }

        NSMutableDictionary *payload = [@{
            @"text": text,
            @"pageIndex": @(pageIdx),
            @"pageLabel": pageLabel,
            @"rects": rects,
        } mutableCopy];
        if (nextRects.count > 0) payload[@"nextPageRects"] = nextRects;
        NSData *json = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
        if (!json || json.length == 0) return 0;
        text_cb(ctx, (const char *)json.bytes, (size_t)json.length);
        if (clear_after) {
            [pdfView clearSelection];
        }
        return 1;
    }
}

/// Overlays synced highlight/underline annotations onto the embedded native PDFView pages.
/// Must run on the macOS main thread.
void openpaper_pdfview_set_annotations(void *ns_window_ptr, const char *json_utf8) {
    if (!ns_window_ptr || !json_utf8) return;
    @autoreleasepool {
        NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
        PDFView *pdfView = find_embedded_pdfview(win.contentView);
        if (!pdfView || !pdfView.document) return;
        PDFDocument *doc = pdfView.document;

        // Remove previous Readdikulus overlay annotations.
        NSUInteger pageCount = doc.pageCount;
        for (NSUInteger i = 0; i < pageCount; i++) {
            PDFPage *page = [doc pageAtIndex:i];
            if (!page) continue;
            NSArray<PDFAnnotation *> *existing = [page.annotations copy];
            for (PDFAnnotation *a in existing) {
                if ([a.userName isEqualToString:@"readdikulus"]) {
                    [page removeAnnotation:a];
                }
            }
        }

        NSData *data = [NSData dataWithBytes:json_utf8 length:strlen(json_utf8)];
        id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (![parsed isKindOfClass:[NSArray class]]) return;

        for (id entry in (NSArray *)parsed) {
            if (![entry isKindOfClass:[NSDictionary class]]) continue;
            NSDictionary *d = (NSDictionary *)entry;
            NSNumber *pIdxNum = d[@"pageIndex"];
            NSArray *rects = d[@"rects"];
            if (![pIdxNum isKindOfClass:[NSNumber class]] || ![rects isKindOfClass:[NSArray class]]) continue;
            NSUInteger pIdx = pIdxNum.unsignedIntegerValue;
            if (pIdx >= pageCount) continue;
            PDFPage *page = [doc pageAtIndex:pIdx];
            if (!page) continue;

            NSString *kind = [d[@"type"] isKindOfClass:[NSString class]] ? d[@"type"] : @"highlight";
            NSString *hex = [d[@"color"] isKindOfClass:[NSString class]] ? d[@"color"] : @"#ffd400";
            NSString *subtype = [kind isEqualToString:@"underline"]
                ? PDFAnnotationSubtypeUnderline
                : PDFAnnotationSubtypeHighlight;
            NSColor *col = color_from_hex(hex, [kind isEqualToString:@"underline"] ? 0.92 : 0.42);

            for (id rObj in rects) {
                if (![rObj isKindOfClass:[NSArray class]]) continue;
                NSArray *r = (NSArray *)rObj;
                if (r.count < 4) continue;
                double x0 = [r[0] doubleValue];
                double y0 = [r[1] doubleValue];
                double x1 = [r[2] doubleValue];
                double y1 = [r[3] doubleValue];
                if (!(x1 > x0 && y1 > y0)) continue;
                CGRect bounds = CGRectMake(x0, y0, x1 - x0, y1 - y0);
                PDFAnnotation *ann = [[PDFAnnotation alloc] initWithBounds:bounds
                                                                   forType:subtype
                                                            withProperties:nil];
                ann.color = col;
                ann.userName = @"readdikulus";
                [page addAnnotation:ann];
            }
        }
        [pdfView setNeedsDisplay:YES];
    }
}

/// Renders a top-down crop rectangle `(crop_x, crop_y, crop_w, crop_h)` in PDF points from
/// `page_index` of `pdf_bytes` at `scale` DPI factor, trims excess pure-white outer margins,
/// encodes to JPEG, and delivers the bytes to `bytes_cb`. Returns 1 on success, 0 on failure
/// or if the cropped region is blank.
int openpaper_pdfkit_render_crop(
    const uint8_t *pdf_bytes,
    size_t pdf_len,
    size_t page_index,
    double crop_x,
    double crop_y,
    double crop_w,
    double crop_h,
    double scale,
    void *ctx,
    OpenPaperBytesCb bytes_cb
) {
    if (pdf_bytes == NULL || pdf_len == 0 || bytes_cb == NULL) {
        return 0;
    }
    if (!(crop_w >= 20.0 && crop_h >= 20.0 && scale > 0.2)) {
        return 0;
    }
    @autoreleasepool {
        NSData *data = [NSData dataWithBytesNoCopy:(void *)pdf_bytes length:pdf_len freeWhenDone:NO];
        if (!data) return 0;
        PDFDocument *doc = [[PDFDocument alloc] initWithData:data];
        if (!doc) return 0;
        if (doc.isLocked && ![doc unlockWithPassword:@""]) return 0;
        if (page_index >= doc.pageCount) return 0;
        PDFPage *page = [doc pageAtIndex:page_index];
        if (!page) return 0;

        CGRect media = [page boundsForBox:kPDFDisplayBoxMediaBox];
        double pw = media.size.width;
        double ph = media.size.height;
        if (!(pw > 20.0 && ph > 20.0)) return 0;

        double x0 = fmax(0.0, fmin(crop_x, pw - 20.0));
        double y0 = fmax(0.0, fmin(crop_y, ph - 20.0));
        double cw = fmin(crop_w, pw - x0);
        double ch = fmin(crop_h, ph - y0);
        if (!(cw >= 20.0 && ch >= 20.0)) return 0;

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
        if (nonWhite < 160 || maxX <= minX || maxY <= minY) {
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

        NSData *jpeg = [outRep representationUsingType:NSBitmapImageFileTypeJPEG
                                            properties:@{ NSImageCompressionFactor: @(0.90) }];
        if (!jpeg || jpeg.length == 0) return 0;
        bytes_cb(ctx, (const uint8_t *)jpeg.bytes, (size_t)jpeg.length);
        return 1;
    }
}

// ---- Reader <-> PDF position sync ----------------------------------------------------------

/// Scrolls the embedded PDFView to the first of `needles_json` (a JSON array of short phrases,
/// best first) found in the document, and briefly selects it. Returns the 1-based page number,
/// or 0 when none is found. Must run on the macOS main thread.
int openpaper_pdfview_find(void *ns_window_ptr, const char *needles_json) {
    if (!ns_window_ptr || !needles_json) return 0;
    @autoreleasepool {
        NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
        PDFView *pdfView = find_embedded_pdfview(win.contentView);
        if (!pdfView || !pdfView.document) return 0;
        NSData *data = [NSData dataWithBytes:needles_json length:strlen(needles_json)];
        NSArray *needles = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (![needles isKindOfClass:[NSArray class]]) return 0;
        NSStringCompareOptions opts = NSCaseInsensitiveSearch | NSDiacriticInsensitiveSearch;
        for (id item in needles) {
            if (![item isKindOfClass:[NSString class]] || [(NSString *)item length] < 6) continue;
            PDFSelection *hit = [pdfView.document findString:(NSString *)item fromSelection:nil withOptions:opts];
            if (!hit || hit.pages.count == 0) continue;
            PDFPage *page = hit.pages[0];
            [pdfView setCurrentSelection:hit animate:YES];
            [pdfView goToSelection:hit];
            NSUInteger idx = [pdfView.document indexForPage:page];
            return idx == NSNotFound ? 1 : (int)idx + 1;
        }
        return 0;
    }
}

/// Text from the top of the visible area of the embedded PDFView down to the end of that page,
/// as JSON `{"pageIndex":n,"text":"..."}` (text capped at 2000 characters). Must run on main thread.
int openpaper_pdfview_visible_text(void *ns_window_ptr, void *ctx, OpenPaperTextCb text_cb) {
    if (!ns_window_ptr || !text_cb) return 0;
    @autoreleasepool {
        NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
        PDFView *pdfView = find_embedded_pdfview(win.contentView);
        if (!pdfView || !pdfView.document) return 0;
        NSRect b = pdfView.bounds;
        NSPoint top = NSMakePoint(NSMidX(b), pdfView.isFlipped ? NSMinY(b) + 24 : NSMaxY(b) - 24);
        PDFPage *page = [pdfView pageForPoint:top nearest:YES];
        if (!page) page = pdfView.currentPage;
        if (!page) return 0;
        NSRect box = [page boundsForBox:kPDFDisplayBoxCropBox];
        NSPoint pp = [pdfView convertPoint:top toPage:page];
        CGFloat y = fmin(NSMaxY(box), fmax(NSMinY(box), pp.y));
        PDFSelection *sel = [page selectionForRect:NSMakeRect(NSMinX(box), NSMinY(box), box.size.width, y - NSMinY(box))];
        NSString *text = sel.string;
        if (!text || text.length < 40) text = page.string;
        if (!text) return 0;
        if (text.length > 2000) text = [text substringToIndex:2000];
        NSUInteger idx = [pdfView.document indexForPage:page];
        NSDictionary *payload = @{ @"pageIndex": @(idx == NSNotFound ? 0 : idx), @"text": text };
        NSData *json = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
        if (!json || json.length == 0) return 0;
        text_cb(ctx, (const char *)json.bytes, (size_t)json.length);
        return 1;
    }
}
