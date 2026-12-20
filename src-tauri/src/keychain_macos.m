#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static NSString *const kServiceName = @"app.readdikulus.desktop";

/// Returns a stable per-machine hardware UUID string without prompting or spawning subprocesses.
char *readdikulus_machine_uuid(void) {
    uuid_t uuid;
    struct timespec ts = { 1, 0 };
    if (gethostuuid(uuid, &ts) != 0) {
        return NULL;
    }
    char out[37];
    uuid_unparse_lower(uuid, out);
    char *buf = (char *)malloc(37);
    if (!buf) return NULL;
    memcpy(buf, out, 37);
    return buf;
}

/// Checks if a legacy Keychain item exists using attributes only with UI auth strictly disabled
/// so macOS never blocks or pops up a password prompt even if the login keychain is locked.
int32_t readdikulus_keychain_has_item(const char *account_c) {
    if (!account_c) return 0;
    @autoreleasepool {
        NSString *account = [NSString stringWithUTF8String:account_c];
        if (!account) return 0;
        NSDictionary *query = @{
            (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
            (__bridge id)kSecAttrService: kServiceName,
            (__bridge id)kSecAttrAccount: account,
            (__bridge id)kSecReturnAttributes: @YES,
            (__bridge id)kSecMatchLimit: (__bridge id)kSecMatchLimitOne,
            (__bridge id)kSecUseAuthenticationUI: (__bridge id)kSecUseAuthenticationUIFail,
        };
        CFTypeRef result = NULL;
        OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
        if (result) CFRelease(result);
        return status == errSecSuccess ? 1 : 0;
    }
}

/// One-time user-triggered import from legacy macOS Keychain (never called automatically at startup).
char *readdikulus_keychain_get(const char *account_c) {
    if (!account_c) return NULL;
    @autoreleasepool {
        NSString *account = [NSString stringWithUTF8String:account_c];
        if (!account) return NULL;

        NSDictionary *query = @{
            (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
            (__bridge id)kSecAttrService: kServiceName,
            (__bridge id)kSecAttrAccount: account,
            (__bridge id)kSecReturnData: @YES,
            (__bridge id)kSecMatchLimit: (__bridge id)kSecMatchLimitOne,
        };
        CFTypeRef result = NULL;
        OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
        if (status != errSecSuccess || !result) {
            if (result) CFRelease(result);
            return NULL;
        }
        NSData *data = (__bridge_transfer NSData *)result;
        NSUInteger len = data.length;
        char *buf = (char *)malloc(len + 1);
        if (!buf) return NULL;
        memcpy(buf, data.bytes, len);
        buf[len] = '\0';
        return buf;
    }
}

int32_t readdikulus_keychain_delete(const char *account_c) {
    if (!account_c) return -1;
    @autoreleasepool {
        NSString *account = [NSString stringWithUTF8String:account_c];
        if (!account) return -1;
        NSDictionary *query = @{
            (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
            (__bridge id)kSecAttrService: kServiceName,
            (__bridge id)kSecAttrAccount: account,
        };
        OSStatus status = SecItemDelete((__bridge CFDictionaryRef)query);
        if (status == errSecItemNotFound) return 0;
        return (int32_t)status;
    }
}

void readdikulus_keychain_free(char *ptr) {
    if (ptr) free(ptr);
}
