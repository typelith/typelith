// Exercise the real delegate without creating NSApplication or sending an event to the system.
#import "launcher.m"
#include <assert.h>

int main(void) {
  @autoreleasepool {
    LithLaunchDelegate *delegate = [LithLaunchDelegate new];
    NSAppleEventDescriptor *event = [NSAppleEventDescriptor appleEventWithEventClass:kInternetEventClass
        eventID:kAEGetURL targetDescriptor:nil returnID:kAutoGenerateReturnID transactionID:kAnyTransactionID];
    [event setParamDescriptor:[NSAppleEventDescriptor descriptorWithString:@"example:cold"] forKeyword:keyDirectObject];
    [delegate getURL:event reply:nil];
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    __block int notified = 0;
    id token = [center addObserverForName:@"LapisLaunchAvailable" object:nil queue:nil
                              usingBlock:^(NSNotification *note) { notified++; }];
    [delegate application:NSApp openURLs:@[[NSURL URLWithString:@"file:///a%20b"], [NSURL URLWithString:@"example:live"]]];
    assert(notified == 1);
    NSMutableArray *batches = [NSMutableArray new];
    [center postNotificationName:@"LapisTakeLaunches" object:batches];
    NSArray *expected = @[@[@"example:cold"], @[@"file:///a%20b", @"example:live"]];
    assert([batches isEqual:expected]);
    [batches removeAllObjects];
    [center postNotificationName:@"LapisTakeLaunches" object:batches];
    assert(batches.count == 0);
    [center removeObserver:token];
  }
  return 0;
}
