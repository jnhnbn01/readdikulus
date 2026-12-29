#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>

static void openpaper_run_on_main(dispatch_block_t block) {
    if ([NSThread isMainThread]) {
        block();
    } else {
        dispatch_async(dispatch_get_main_queue(), block);
    }
}

static void openpaper_make_webviews_transparent(NSView *view) {
    if (!view) return;
    Class wkClass = NSClassFromString(@"WKWebView");
    if (wkClass && [view isKindOfClass:wkClass]) {
        @try {
            [view setValue:@NO forKey:@"drawsBackground"];
        } @catch (NSException *_) {
            // Older/newer WebKit variants may restrict KVC.
        }
        @try {
            [view setValue:@NO forKey:@"allowsBackForwardNavigationGestures"];
        } @catch (NSException *_) {
            // Ignore on WebKit variants that disallow KVC here.
        }
        view.wantsLayer = YES;
        if (view.layer) {
            view.layer.backgroundColor = CGColorGetConstantColor(kCGColorClear);
            view.layer.opaque = NO;
        }
    }
    for (NSView *sub in view.subviews) {
        openpaper_make_webviews_transparent(sub);
    }
}

/// Safe runtime setter for NSGlassEffectView properties without emitting clang's
/// `___isPlatformVersionAtLeast` helper symbol (which Rust `-nodefaultlibs` omits).
static void openpaper_try_set_kvc(id obj, NSString *key, id value) {
    if (!obj || !key) return;
    @try {
        [obj setValue:value forKey:key];
    } @catch (NSException *_) {
        // Ignore on macOS releases that don't expose this property.
    }
}

static void openpaper_apply_macos_glass_inner(NSWindow *win, BOOL allow_retry) {
    if (!win) return;
    openpaper_run_on_main(^{
        [win setOpaque:NO];
        [win setBackgroundColor:[NSColor clearColor]];
        [win setTitlebarAppearsTransparent:YES];
        [win setHasShadow:YES];

        NSView *content = win.contentView;
        if (!content) return;
        content.wantsLayer = YES;
        if (content.layer) {
            content.layer.backgroundColor = CGColorGetConstantColor(kCGColorClear);
            content.layer.opaque = NO;
        }

        openpaper_make_webviews_transparent(content);

        // Avoid adding duplicate backdrop views if invoked more than once.
        for (NSView *sub in content.subviews) {
            if ([sub.identifier isEqualToString:@"OpenPaperGlassBackdrop"]) {
                return;
            }
        }

        NSView *first = content.subviews.firstObject;
        if (!first) {
            if (allow_retry) {
                // Defer once if WKWebView has not been attached to contentView yet so the backdrop
                // is guaranteed to sit strictly below the WebView and never cover it.
                __weak NSWindow *weakWin = win;
                dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(80 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
                    openpaper_apply_macos_glass_inner(weakWin, NO);
                });
            }
            return;
        }

        NSView *backdrop = nil;
        Class glassCls = NSClassFromString(@"NSGlassEffectView");
        if (glassCls) {
            backdrop = [[glassCls alloc] initWithFrame:content.bounds];
            openpaper_try_set_kvc(backdrop, @"style", @(0)); // NSGlassEffectViewStyleRegular
            openpaper_try_set_kvc(backdrop, @"cornerRadius", @(0.0));
            backdrop.identifier = @"OpenPaperGlassBackdrop";
            backdrop.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        } else {
            NSVisualEffectView *vev = [[NSVisualEffectView alloc] initWithFrame:content.bounds];
            vev.identifier = @"OpenPaperGlassBackdrop";
            vev.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
            vev.blendingMode = NSVisualEffectBlendingModeBehindWindow;
            vev.material = NSVisualEffectMaterialSidebar;
            vev.state = NSVisualEffectStateActive;
            backdrop = vev;
        }
        backdrop.wantsLayer = YES;
        if (backdrop.layer) {
            backdrop.layer.zPosition = -100;
        }
        [content addSubview:backdrop positioned:NSWindowBelow relativeTo:first];
    });
}

/// Applies native macOS Liquid Glass (`NSGlassEffectView` on macOS 26+, `NSVisualEffectView` fallback)
/// to a Tauri NSWindow so translucent areas (left sidebar and top tab bar) show crisp native glass.
void openpaper_apply_macos_glass(void *ns_window_ptr) {
    if (!ns_window_ptr) return;
    NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
    openpaper_apply_macos_glass_inner(win, YES);
}

void openpaper_set_macos_appearance(void *ns_window_ptr, int is_dark) {
    if (!ns_window_ptr) return;
    NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
    if (!win) return;
    openpaper_run_on_main(^{
        win.appearance = [NSAppearance appearanceNamed:(is_dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua)];
    });
}

/// Points per inch of the screen the window is on, or 0 when the screen doesn't say how large it is.
/// Called on the main thread.
double openpaper_screen_ppi(void *ns_window) {
    NSWindow *win = (__bridge NSWindow *)ns_window;
    NSScreen *screen = win.screen ?: NSScreen.mainScreen;
    NSNumber *number = screen.deviceDescription[@"NSScreenNumber"];
    if (!number) return 0;
    CGDirectDisplayID display = (CGDirectDisplayID)number.unsignedIntValue;
    CGFloat mm = CGDisplayScreenSize(display).width;
    // A turned screen gives its size as if it stood upright.
    double turn = CGDisplayRotation(display);
    if (turn == 90 || turn == 270) mm = CGDisplayScreenSize(display).height;
    if (mm < 50) return 0;
    return screen.frame.size.width / (mm / 25.4);
}
