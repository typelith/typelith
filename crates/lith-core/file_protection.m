#import <Foundation/Foundation.h>

// Use Foundation by path. Opening and closing a second descriptor can drop
// the process's POSIX locks on an active SQLite database.
int lith_protect_until_first_unlock(const char *path) {
    @autoreleasepool {
        NSString *name = [NSString stringWithUTF8String:path];
        NSFileManager *files = [NSFileManager defaultManager];
        NSError *error = nil;
        NSDictionary *attrs = [files attributesOfItemAtPath:name error:&error];
        if (attrs) {
            NSString *protection = NSFileProtectionCompleteUntilFirstUserAuthentication;
            if ([attrs[NSFileProtectionKey] isEqual:protection]) return 1;
            if ([files setAttributes:@{ NSFileProtectionKey: protection } ofItemAtPath:name error:&error]) return 1;
        }
        // A WAL sidecar may not exist yet or may disappear during checkpoint.
        return [error.domain isEqual:NSCocoaErrorDomain] &&
            (error.code == NSFileReadNoSuchFileError || error.code == NSFileNoSuchFileError);
    }
}
