#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/message.h>
#import <objc/runtime.h>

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

/// In Low Power Mode WebKit draws a page only at half the speed of the screen, which shows as soon as something is dragged. There is no
/// setting for it. Told that the screen is twice as fast, and that it need not stay near 60, it draws 60 frames a second again. Both are
/// private to WebKit: where one is missing, everything stays as it was.
@interface OpenPaperFrames : NSObject
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic) BOOL doubled;
- (void)settle;
@end

static void openpaper_each_webview(NSView *view, void (^with)(NSView *)) {
    Class web = NSClassFromString(@"WKWebView");
    if (web && [view isKindOfClass:web]) with(view);
    for (NSView *sub in view.subviews) openpaper_each_webview(sub, with);
}

@implementation OpenPaperFrames
- (void)watch {
    NSNotificationCenter *c = NSNotificationCenter.defaultCenter;
    [c addObserver:self selector:@selector(later:) name:NSProcessInfoPowerStateDidChangeNotification object:nil];
    // WebKit is told the screen's own speed again with each of these.
    for (NSNotificationName n in @[NSWindowDidChangeScreenNotification, NSWindowDidChangeScreenProfileNotification, NSWindowDidChangeOcclusionStateNotification, NSWindowDidDeminiaturizeNotification, NSWindowDidExitFullScreenNotification, NSWindowDidEnterFullScreenNotification])
        [c addObserver:self selector:@selector(later:) name:n object:self.window];
}
- (void)later:(NSNotification *)_ {
    __weak OpenPaperFrames *me = self;
    dispatch_async(dispatch_get_main_queue(), ^{ [me settle]; });
}
- (void)settle {
    NSWindow *w = self.window;
    NSScreen *screen = w.screen;
    if (!w || !screen) return;
    BOOL low = NSProcessInfo.processInfo.lowPowerModeEnabled;
    if (!low && !self.doubled) return;
    self.doubled = low;
    unsigned display = [screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue];
    unsigned speed = (unsigned)MAX(60, screen.maximumFramesPerSecond);
    if (low && speed < 120) speed = 120;
    openpaper_each_webview(w.contentView, ^(NSView *view) {
        SEL tell = NSSelectorFromString(@"_setDisplayForTesting:nominalFramesPerSecond:");
        SEL list = NSSelectorFromString(@"_features"), set = NSSelectorFromString(@"_setEnabled:forFeature:");
        @try {
            id prefs = [[view valueForKey:@"configuration"] valueForKey:@"preferences"];
            if (![view respondsToSelector:tell] || ![prefs respondsToSelector:set] || ![[prefs class] respondsToSelector:list]) return;
            NSArray *features = ((id(*)(id, SEL))objc_msgSend)([prefs class], list);
            for (id f in features)
                if ([[f valueForKey:@"key"] isEqual:@"PreferPageRenderingUpdatesNear60FPSEnabled"]) ((void (*)(id, SEL, BOOL, id))objc_msgSend)(prefs, set, !low, f);
            ((void (*)(id, SEL, unsigned, unsigned))objc_msgSend)(view, tell, display, speed);
        } @catch (NSException *_) {
            // Another WebKit: it draws as it likes.
        }
    });
}
- (void)dealloc {
    [NSNotificationCenter.defaultCenter removeObserver:self];
}
@end

static const void *OpenPaperFramesKey = &OpenPaperFramesKey;

/// Keeps a window's page drawing at the full speed of the screen in Low Power Mode too.
void openpaper_full_frames(void *ns_window_ptr) {
    if (!ns_window_ptr) return;
    NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
    openpaper_run_on_main(^{
        if (objc_getAssociatedObject(win, OpenPaperFramesKey)) return;
        OpenPaperFrames *f = [OpenPaperFrames new];
        f.window = win;
        objc_setAssociatedObject(win, OpenPaperFramesKey, f, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        [f watch];
        [f settle];
        // Its page may only come after the window does, and starts with the speed of the screen.
        for (NSNumber *wait in @[@0.3, @1.5])
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(wait.doubleValue * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ [f settle]; });
    });
}

/// Keeps the window's own three buttons in the middle of the app's bar. AppKit lays its title bar out again whenever the window
/// is resized, gets another title or comes back from full screen, so they are put back each time it does.
@interface OpenPaperLights : NSObject
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic) CGFloat bar;
@property(nonatomic) BOOL placing;
/// The button whose views are watched: AppKit makes new ones, with the window's title for one.
@property(nonatomic, weak) NSButton *watched;
- (void)place;
@end

@implementation OpenPaperLights
- (void)watch {
    NSNotificationCenter *c = NSNotificationCenter.defaultCenter;
    NSWindow *w = self.window;
    for (NSNotificationName n in @[NSWindowDidResizeNotification, NSWindowDidEndLiveResizeNotification, NSWindowDidBecomeKeyNotification, NSWindowDidResignKeyNotification, NSWindowDidBecomeMainNotification, NSWindowDidExitFullScreenNotification, NSWindowDidChangeScreenNotification, NSWindowDidChangeBackingPropertiesNotification, NSWindowDidUpdateNotification]) {
        [c addObserver:self selector:@selector(again:) name:n object:w];
    }
    [w addObserver:self forKeyPath:@"title" options:0 context:NULL];
}
- (void)watchViewsOf:(NSButton *)close {
    if (self.watched == close) return;
    NSNotificationCenter *c = NSNotificationCenter.defaultCenter;
    [c removeObserver:self name:NSViewFrameDidChangeNotification object:nil];
    for (NSView *v in @[close, close.superview, close.superview.superview]) {
        v.postsFrameChangedNotifications = YES;
        [c addObserver:self selector:@selector(again:) name:NSViewFrameDidChangeNotification object:v];
    }
    self.watched = close;
}
- (void)observeValueForKeyPath:(NSString *)_ ofObject:(id)__ change:(NSDictionary *)___ context:(void *)____ {
    [self place];
    // The new title is laid out after this.
    __weak OpenPaperLights *me = self;
    dispatch_async(dispatch_get_main_queue(), ^{ [me place]; });
}
- (void)again:(NSNotification *)_ {
    [self place];
}
- (void)place {
    NSWindow *w = self.window;
    if (!w || self.placing || (w.styleMask & NSWindowStyleMaskFullScreen)) return;
    NSButton *close = [w standardWindowButton:NSWindowCloseButton];
    NSView *title = close.superview, *holder = title.superview;
    if (!close || !holder.superview) return;
    [self watchViewsOf:close];
    self.placing = YES;
    NSRect f = holder.frame;
    f.size.height = self.bar;
    f.origin.y = NSHeight(holder.superview.bounds) - self.bar;
    if (!NSEqualRects(f, holder.frame)) holder.frame = f;
    for (NSNumber *kind in @[@(NSWindowCloseButton), @(NSWindowMiniaturizeButton), @(NSWindowZoomButton)]) {
        NSButton *b = [w standardWindowButton:kind.unsignedIntegerValue];
        if (!b) continue;
        // Measured in the window, whatever the views between are laid out like.
        NSRect at = [b convertRect:b.bounds toView:nil];
        CGFloat off = (NSHeight(w.frame) - NSMidY(at)) - self.bar / 2;
        if (fabs(off) > 0.01) [b setFrameOrigin:NSMakePoint(NSMinX(b.frame), NSMinY(b.frame) + (b.superview.isFlipped ? -off : off))];
    }
    self.placing = NO;
}
- (void)dealloc {
    [NSNotificationCenter.defaultCenter removeObserver:self];
}
@end

static const void *OpenPaperLightsKey = &OpenPaperLightsKey;

static void openpaper_center_lights_inner(NSWindow *win, double bar) {
    OpenPaperLights *l = objc_getAssociatedObject(win, OpenPaperLightsKey);
    if (!l) {
        l = [OpenPaperLights new];
        l.window = win;
        objc_setAssociatedObject(win, OpenPaperLightsKey, l, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        [l watch];
    }
    l.bar = bar;
    [l place];
}

/// Puts the window's own three buttons in the middle of a bar this high, and keeps them there.
void openpaper_center_lights(void *ns_window_ptr, double bar) {
    if (!ns_window_ptr) return;
    NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
    openpaper_run_on_main(^{ openpaper_center_lights_inner(win, bar); });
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
