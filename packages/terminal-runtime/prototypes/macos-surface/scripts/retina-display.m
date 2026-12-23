// Gives a desktop without a Retina screen a 2x main display, through CoreGraphics' private CGVirtualDisplay: hosted macOS
// runners only offer 1x modes. The display lives as long as this process; it prints "ready" once AppKit reports scale 2.
#import <AppKit/AppKit.h>

@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(NSUInteger)width height:(NSUInteger)height refreshRate:(double)rate;
@end
@interface CGVirtualDisplayDescriptor : NSObject
@property(nonatomic, strong) dispatch_queue_t queue;
@property(nonatomic, strong) NSString *name;
@property(nonatomic) uint32_t maxPixelsWide, maxPixelsHigh, productID, vendorID, serialNum;
@property(nonatomic) CGSize sizeInMillimeters;
@end
@interface CGVirtualDisplaySettings : NSObject
@property(nonatomic) uint32_t hiDPI;
@property(nonatomic, strong) NSArray *modes;
@end
@interface CGVirtualDisplay : NSObject
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)descriptor;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)settings;
@property(nonatomic, readonly) uint32_t displayID;
@end

static void pump(double seconds) { [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]]; }

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    CGVirtualDisplayDescriptor *descriptor = [NSClassFromString(@"CGVirtualDisplayDescriptor") new];
    descriptor.queue = dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0);
    descriptor.name = @"lazysh-2x";
    descriptor.maxPixelsWide = 2560;
    descriptor.maxPixelsHigh = 1600;
    descriptor.sizeInMillimeters = CGSizeMake(286, 179);
    descriptor.vendorID = 0x1234;
    descriptor.productID = 0x5678;
    descriptor.serialNum = 1;
    CGVirtualDisplay *display = [[NSClassFromString(@"CGVirtualDisplay") alloc] initWithDescriptor:descriptor];
    CGVirtualDisplaySettings *settings = [NSClassFromString(@"CGVirtualDisplaySettings") new];
    settings.hiDPI = 1;
    Class mode = NSClassFromString(@"CGVirtualDisplayMode");
    settings.modes = @[ [[mode alloc] initWithWidth:1280 height:800 refreshRate:60], [[mode alloc] initWithWidth:2560 height:1600 refreshRate:60] ];
    if (!display || ![display applySettings:settings]) { fputs("no virtual display\n", stderr); return 2; }
    pump(5);
    // The new display lists no modes until the desktop has been reconfigured once, so make it the main display first.
    CGDisplayConfigRef config;
    CGBeginDisplayConfiguration(&config);
    CGDirectDisplayID first = CGMainDisplayID();
    CGConfigureDisplayOrigin(config, display.displayID, 0, 0);
    if (first != display.displayID) CGConfigureDisplayOrigin(config, first, 1280, 0);
    if (CGCompleteDisplayConfiguration(config, kCGConfigureForSession) != kCGErrorSuccess) return 4;
    pump(5);
    if (NSScreen.screens.firstObject.backingScaleFactor != 2) {
      NSDictionary *all = @{(__bridge NSString *)kCGDisplayShowDuplicateLowResolutionModes : @YES};
      NSArray *modes = CFBridgingRelease(CGDisplayCopyAllDisplayModes(display.displayID, (__bridge CFDictionaryRef)all));
      for (id item in modes) {
        CGDisplayModeRef mode2x = (__bridge CGDisplayModeRef)item;
        if (CGDisplayModeGetWidth(mode2x) == 1280 && CGDisplayModeGetPixelWidth(mode2x) == 2560) {
          CGDisplaySetDisplayMode(display.displayID, mode2x, NULL);
          pump(5);
          break;
        }
      }
    }
    if (NSScreen.screens.firstObject.backingScaleFactor != 2) { fputs("the main screen is not 2x\n", stderr); return 3; }
    puts("ready");
    fflush(stdout);
    for (;;) pump(60);
  }
}
