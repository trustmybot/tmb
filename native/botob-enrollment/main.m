#import <Foundation/Foundation.h>
#import <CommonCrypto/CommonDigest.h>
#include <fcntl.h>
#include <libproc.h>
#include <mach-o/dyld.h>
#include <mach-o/loader.h>
#include <stdio.h>
#include <poll.h>
#include <signal.h>
#include <sqlite3.h>
#include <sys/proc_info.h>
#include <sys/stat.h>
#include <unistd.h>

__attribute__((used, section("__TEXT,__btb_enroll")))
static const char enrollmentMarker[] = "BTB_ENROLLMENT_INTEGRATION_V1";

#if defined(__arm64__)
static NSString *const architecture = @"arm64";
#elif defined(__x86_64__)
static NSString *const architecture = @"x64";
#else
#error Unsupported enrollment helper architecture
#endif

static NSString *canonical(NSString *file) {
    if (![file isKindOfClass:NSString.class] || ![file isAbsolutePath] || [file containsString:@"\0"]) return nil;
    char *resolved = realpath(file.fileSystemRepresentation, NULL);
    if (!resolved) return nil;
    NSString *value = [NSString stringWithUTF8String:resolved];
    free(resolved);
    return value;
}

static BOOL matches(NSString *value, NSString *pattern) {
    if (![value isKindOfClass:NSString.class]) return NO;
    NSRange range = [value rangeOfString:pattern options:NSRegularExpressionSearch];
    return range.location == 0 && range.length == value.length;
}

static BOOL privateDirectory(NSString *path) {
    struct stat info;
    return path && lstat(path.fileSystemRepresentation, &info) == 0 &&
        S_ISDIR(info.st_mode) && info.st_uid == geteuid() && !(info.st_mode & 077);
}

static NSData *readOwnedFile(NSString *path, NSUInteger limit, BOOL headerOnly, BOOL privateFile, mode_t exactMode) {
    if (!path) return nil;
    int fd = open(path.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return nil;
    struct stat info;
    NSMutableData *data = nil;
    if (fstat(fd, &info) != 0 || !S_ISREG(info.st_mode) || info.st_uid != geteuid() ||
        (info.st_mode & 022) || (exactMode && ((info.st_mode & 07777) != exactMode || info.st_nlink != 1)) ||
        (privateFile && (info.st_mode & 077)) || (!headerOnly && (NSUInteger)info.st_size > limit)) goto done;
    data = [NSMutableData data];
    char buffer[4096];
    while (data.length < limit) {
        ssize_t count = read(fd, buffer, MIN(sizeof(buffer), limit - data.length));
        if (count < 0 && errno == EINTR) continue;
        if (count < 0 || (count == 0 && headerOnly)) { data = nil; break; }
        if (count == 0) break;
        char *newline = headerOnly ? memchr(buffer, '\n', (size_t)count) : NULL;
        [data appendBytes:buffer length:newline ? (NSUInteger)(newline - buffer + 1) : (NSUInteger)count];
        if (newline) break;
    }
    if (headerOnly && data.length && ((const char *)data.bytes)[data.length - 1] != '\n') data = nil;
    if (!headerOnly && data.length != (NSUInteger)info.st_size) data = nil;
done:
    close(fd);
    return data;
}

static NSData *readFile(NSString *path, NSUInteger limit, BOOL headerOnly, BOOL privateFile) {
    return readOwnedFile(path, limit, headerOnly, privateFile, 0);
}

static NSDictionary *jsonObject(NSData *data) {
    if (!data.length) return nil;
    id value = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    return [value isKindOfClass:NSDictionary.class] ? value : nil;
}

static NSString *sha256(NSData *data) {
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    NSMutableString *hex = [NSMutableString stringWithCapacity:2 * sizeof(digest)];
    for (size_t i = 0; i < sizeof(digest); i++) [hex appendFormat:@"%02x", digest[i]];
    return hex;
}

static long long nowMs(void) {
    return (long long)(NSDate.date.timeIntervalSince1970 * 1000);
}

static BOOL isFresh(long long occurred) {
    long long now = nowMs();
    return occurred > 0 && occurred <= now && now - occurred <= 10000;
}

static NSString *processPath(pid_t pid, struct proc_bsdinfo *info) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (pid <= 1 || proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, info, sizeof(*info)) != sizeof(*info) ||
        info->pbi_uid != geteuid() || proc_pidpath(pid, path, sizeof(path)) <= 0) return nil;
    return [NSString stringWithUTF8String:path];
}

static BOOL trustedParent(long long occurred) {
    struct proc_bsdinfo info;
    NSString *program = processPath(getppid(), &info);
    if ([@[@"/bin/sh", @"/bin/bash", @"/bin/zsh", @"/bin/dash"] containsObject:program ?: @""]) {
        program = processPath((pid_t)info.pbi_ppid, &info);
    }
    return [@[@"codex", @"codex-aarch64-apple-darwin", @"codex-x86_64-apple-darwin"] containsObject:program.lastPathComponent ?: @""] &&
        occurred >= (long long)info.pbi_start_tvsec * 1000 + (long long)info.pbi_start_tvusec / 1000;
}

// The conversation's own rollout ID or a later page's; nil when the name is not of this conversation.
// src/adapters/codex/botob-rollout.ts makes the same rollout checks, so a change to one needs the same change to the other.
static NSString *rolloutIdOf(NSString *file, NSString *session) {
    NSString *leaf = file.lastPathComponent;
    if (![leaf hasPrefix:@"rollout-"] || ![leaf hasSuffix:@".jsonl"]) return nil;
    NSString *stem = leaf.stringByDeletingPathExtension, *rolloutId = session;
    NSRange page = [stem rangeOfString:@"_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\z" options:NSRegularExpressionSearch];
    if (page.location != NSNotFound) {
        rolloutId = [stem substringFromIndex:page.location + 1];
        stem = [stem substringToIndex:page.location];
    }
    return [stem hasSuffix:[@"-" stringByAppendingString:session]] ? rolloutId : nil;
}

static BOOL ownFile(NSString *file) {
    struct stat info;
    return lstat(file.fileSystemRepresentation, &info) == 0 && S_ISREG(info.st_mode) &&
        info.st_uid == geteuid() && !(info.st_mode & 022) && info.st_nlink == 1;
}

static BOOL usesWal(NSString *file) {
    int fd = open(file.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return YES;
    unsigned char readVersion = 0;
    BOOL wal = pread(fd, &readVersion, 1, 19) == 1 && readVersion == 2;
    close(fd);
    return wal;
}

static int stopQuery(__unused void *context) {
    return 1;
}

static NSString *stateFile(NSString *home) {
    return [home stringByAppendingPathComponent:@"state_5.sqlite"];
}

// Whether Codex has no state file at all; one that exists but cannot be read is not absent.
static BOOL hasNoState(NSString *home) {
    struct stat info;
    return lstat(stateFile(home).fileSystemRepresentation, &info) != 0 && errno == ENOENT;
}

// The rollout of the conversation's one live row in Codex's state; nil when no such row is proven. A read-only connection
// would still create a missing -wal or -shm file, so a WAL database is opened only when it has both.
static NSString *liveRollout(NSString *home, NSString *session) {
    NSString *file = stateFile(home);
    if (!ownFile(file) || (usesWal(file) &&
        (!ownFile([file stringByAppendingString:@"-wal"]) || !ownFile([file stringByAppendingString:@"-shm"])))) return nil;
    NSString *uri = [[NSURL fileURLWithPath:file isDirectory:NO].absoluteString stringByAppendingString:@"?mode=ro&readonly_shm=1"];
    sqlite3 *db = NULL;
    sqlite3_stmt *query = NULL;
    NSString *mapped = nil;
    if (sqlite3_open_v2(uri.UTF8String, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI | SQLITE_OPEN_NOFOLLOW, NULL) == SQLITE_OK) {
        sqlite3_busy_timeout(db, 250);
        sqlite3_progress_handler(db, 1000000, stopQuery, NULL);
        if (sqlite3_prepare_v2(db, "SELECT rollout_path, archived FROM threads WHERE id = ? LIMIT 2", -1, &query, NULL) == SQLITE_OK &&
            sqlite3_bind_text(query, 1, session.UTF8String, -1, SQLITE_TRANSIENT) == SQLITE_OK &&
            sqlite3_step(query) == SQLITE_ROW && sqlite3_column_type(query, 0) == SQLITE_TEXT &&
            sqlite3_column_type(query, 1) == SQLITE_INTEGER && sqlite3_column_int64(query, 1) == 0) {
            const void *text = sqlite3_column_text(query, 0);
            int length = sqlite3_column_bytes(query, 0);
            if (text && length <= PATH_MAX) {
                mapped = [[NSString alloc] initWithBytes:text length:(NSUInteger)length encoding:NSUTF8StringEncoding];
            }
            if (sqlite3_step(query) != SQLITE_DONE) mapped = nil;
        }
    }
    sqlite3_finalize(query);
    sqlite3_close(db);
    return mapped;
}

// Whether history_base is absent or well formed. Its thread_id is the ID of the rollout the page builds on, which after a
// second rewind is another page's, so it says nothing about whose conversation this is.
static BOOL validBase(id base, NSString *rolloutId) {
    if (!base) return YES;
    if (![base isKindOfClass:NSDictionary.class]) return NO;
    id baseId = base[@"thread_id"];
    return matches(baseId, @"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}") && ![baseId isEqual:rolloutId];
}

static BOOL currentHistory(NSDictionary *header, NSString *home, NSString *session, NSString *file, NSString *rolloutId) {
    id mode = header[@"history_mode"], base = header[@"history_base"];
    if (base == NSNull.null) base = nil;
    if ([mode isEqual:@"paginated"]) {
        return validBase(base, rolloutId) && [liveRollout(home, session) isEqual:file];
    }
    return (!mode || mode == NSNull.null || [mode isEqual:@"legacy"]) && !base &&
        [rolloutId isEqual:session] && (hasNoState(home) || [liveRollout(home, session) isEqual:file]);
}

static BOOL mainRollout(NSString *home, NSString *session, NSString *scope, NSString *file) {
    NSString *sessions = [home stringByAppendingPathComponent:@"sessions"];
    if (![canonical(sessions) isEqual:sessions] || ![file isKindOfClass:NSString.class] ||
        ![file hasPrefix:[sessions stringByAppendingString:@"/"]] || ![canonical(file) isEqual:file]) return NO;
    NSString *rolloutId = rolloutIdOf(file, session);
    if (!rolloutId) return NO;
    NSDictionary *record = jsonObject(readFile(file, 64 * 1024, YES, NO));
    if (![record[@"type"] isEqual:@"session_meta"] || ![record[@"payload"] isKindOfClass:NSDictionary.class]) return NO;
    NSDictionary *header = record[@"payload"];
    if (![header[@"id"] isEqual:session] || ![header[@"thread_source"] isEqual:@"user"]) return NO;
    for (NSString *field in @[@"parent_thread_id", @"agent_id", @"agent_nickname", @"agent_role"]) {
        if (header[field] && header[field] != NSNull.null) return NO;
    }
    for (NSString *field in @[@"session_id", @"thread_id", @"root_thread_id"]) {
        id identity = header[field];
        if (identity && identity != NSNull.null && ![identity isEqual:session]) return NO;
    }
    if (![header[@"cwd"] isKindOfClass:NSString.class] || ![canonical(header[@"cwd"]) isEqual:scope] ||
        !currentHistory(header, home, session, file, rolloutId)) return NO;
    return ([header[@"originator"] isEqual:@"codex-tui"] && [header[@"source"] isEqual:@"cli"]) ||
        ([header[@"originator"] isEqual:@"Codex Desktop"] && [header[@"source"] isEqual:@"vscode"]);
}

static NSString *managedRoot(void) {
    uint32_t capacity = PATH_MAX;
    char path[PATH_MAX];
    if (_NSGetExecutablePath(path, &capacity) != 0) return nil;
    NSString *selfPath = canonical([NSString stringWithUTF8String:path]);
    NSString *authorityDir = selfPath.stringByDeletingLastPathComponent;
    NSString *root = authorityDir.stringByDeletingLastPathComponent;
    if (![selfPath.lastPathComponent isEqual:@"tmb-codex-enrollment"] ||
        ![authorityDir.lastPathComponent isEqual:@"enrollment"] ||
        !privateDirectory(authorityDir) || !privateDirectory(root)) return nil;
    return root;
}

static BOOL safeDataHome(NSString *home) {
    NSString *parent = home.stringByDeletingLastPathComponent;
    struct stat info;
    if (!home.isAbsolutePath || [home containsString:@"\0"] || [home isEqual:parent] ||
        ![[parent stringByAppendingPathComponent:home.lastPathComponent] isEqual:home] ||
        [@[@".", @".."] containsObject:home.lastPathComponent] || ![canonical(parent) isEqual:parent] ||
        lstat(parent.fileSystemRepresentation, &info) != 0 || !S_ISDIR(info.st_mode) ||
        info.st_uid != geteuid() || (info.st_mode & 022)) return NO;
    if (lstat(home.fileSystemRepresentation, &info) != 0) return errno == ENOENT;
    return privateDirectory(home) && [canonical(home) isEqual:home];
}

static BOOL releaseVersion(NSString *version) {
    if (!matches(version, @"(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\\.[0-9A-Za-z-]+)*)?(\\+[0-9A-Za-z-]+(\\.[0-9A-Za-z-]+)*)?") ||
        version.length > 120) return NO;
    NSString *withoutBuild = [[version componentsSeparatedByString:@"+"] firstObject];
    NSRange separator = [withoutBuild rangeOfString:@"-"];
    if (separator.location != NSNotFound) {
        for (NSString *identifier in [[withoutBuild substringFromIndex:NSMaxRange(separator)] componentsSeparatedByString:@"."]) {
            if (matches(identifier, @"0[0-9]+")) return NO;
        }
    }
    return YES;
}

static BOOL positiveInteger(id value) {
    if (![value isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID()) return NO;
    double number = [value doubleValue];
    return number > 0 && number <= 9007199254740991 && [value longLongValue] == number;
}

static BOOL assetDigest(id value) {
    return value == NSNull.null || matches(value, @"[0-9a-f]{64}");
}

static NSDictionary *managedExecutable(NSString *root, NSString *candidate, NSString *home) {
    if (!safeDataHome(home) || !privateDirectory(root) || ![canonical(root) isEqual:root]) return nil;
    NSString *pinFile = [home stringByAppendingString:@".tmb-active.json"];
    NSDictionary *pin = jsonObject(readOwnedFile(pinFile, 16384, NO, YES, 0600));
    NSString *version = pin[@"version"], *digest = pin[@"executableSha256"];
    if (pin.count != 7 || ![pin[@"format"] isEqual:@1] || pin[@"format"] == (__bridge id)kCFBooleanTrue ||
        ![pin[@"botobHome"] isEqual:home] || ![pin[@"executable"] isEqual:candidate] ||
        ![pin[@"arch"] isEqual:architecture] || !releaseVersion(version) || !matches(pin[@"buildId"], @"[0-9a-f]{40}") ||
        !matches(digest, @"[0-9a-f]{64}")) return nil;
    NSString *stage = [root stringByAppendingPathComponent:[NSString stringWithFormat:@"%@-%@", version, architecture]];
    if (!privateDirectory(stage) || ![canonical(stage) isEqual:stage]) return nil;
    NSString *executable = [stage stringByAppendingPathComponent:@"btb"];
    if (![candidate isEqual:executable] || ![canonical(candidate) isEqual:executable]) return nil;
    NSDictionary *metadata = jsonObject(readFile([stage stringByAppendingPathComponent:@"release.json"], 65536, NO, YES));
    if (![metadata[@"version"] isEqual:version] || ![metadata[@"arch"] isEqual:architecture] ||
        ![metadata[@"commit"] isEqual:pin[@"buildId"]] || ![metadata[@"executableSha256"] isEqual:digest] ||
        !positiveInteger(metadata[@"archiveId"]) || !positiveInteger(metadata[@"checksumId"]) ||
        !assetDigest(metadata[@"archiveDigest"]) || !assetDigest(metadata[@"checksumDigest"])) return nil;
    NSData *bytes = readFile(executable, 32 * 1024 * 1024, NO, YES);
    struct mach_header_64 header;
    if (bytes.length < sizeof(header) || access(executable.fileSystemRepresentation, X_OK) != 0) return nil;
    [bytes getBytes:&header length:sizeof(header)];
    cpu_type_t cpu = [architecture isEqual:@"arm64"] ? CPU_TYPE_ARM64 : CPU_TYPE_X86_64;
    return header.magic == MH_MAGIC_64 && header.cputype == cpu && header.filetype == MH_EXECUTE &&
        [sha256(bytes) isEqual:digest] ? pin : nil;
}

static BOOL approvedEnrollment(NSString *root, NSString *scope, NSString *home) {
    NSString *services = [root stringByAppendingPathComponent:@"services"];
    if (!privateDirectory(services) || ![canonical(services) isEqual:services]) return NO;
    NSData *key = [NSJSONSerialization dataWithJSONObject:@[scope, home]
        options:NSJSONWritingWithoutEscapingSlashes error:NULL];
    if (!key) return NO;
    NSString *marker = [services stringByAppendingPathComponent:[sha256(key) stringByAppendingString:@".key.enrollment"]];
    NSData *contents = readOwnedFile(marker, 0, NO, YES, 0600);
    return contents != nil && contents.length == 0;
}

static NSString *consumeHandoff(NSString *results, NSString *nonce, NSDictionary *expected) {
    if (!privateDirectory(results) || ![canonical(results) isEqual:results] || !matches(nonce, @"[0-9a-f]{32}")) return nil;
    NSString *file = [results stringByAppendingPathComponent:[nonce stringByAppendingString:@".handoff"]];
    NSString *claimed = [file stringByAppendingString:@".claimed"];
    if (renamex_np(file.fileSystemRepresentation, claimed.fileSystemRepresentation, RENAME_EXCL) != 0) return nil;
    NSDictionary *record = jsonObject(readOwnedFile(claimed, 16384, NO, YES, 0600));
    if (unlink(claimed.fileSystemRepresentation) != 0 || record.count != expected.count + 1 ||
        ![record[@"rollout"] isKindOfClass:NSString.class]) return nil;
    for (NSString *key in expected) {
        if (![record[key] isEqual:expected[key]]) return nil;
    }
    return record[@"rollout"];
}

static void withWriterLock(NSString *home, void (^operation)(void)) {
    if (!safeDataHome(home)) return;
    NSString *lock = [home stringByAppendingString:@".tmb-writer.lock"];
    if (mkdir(lock.fileSystemRepresentation, 0700) != 0) return;
    struct stat acquired;
    if (lstat(lock.fileSystemRepresentation, &acquired) != 0 || !S_ISDIR(acquired.st_mode) ||
        acquired.st_uid != geteuid() || (acquired.st_mode & 07777) != 0700) return;
    @try {
        operation();
    } @finally {
        struct stat current;
        if (lstat(lock.fileSystemRepresentation, &current) == 0 &&
            current.st_dev == acquired.st_dev && current.st_ino == acquired.st_ino) rmdir(lock.fileSystemRepresentation);
    }
}

static NSDictionary *invoke(NSString *executable, NSString *scope, NSDictionary *environment,
                            NSArray<NSString *> *arguments, NSData *input) {
    NSTask *task = [NSTask new];
    NSPipe *inPipe = [NSPipe pipe];
    NSPipe *outPipe = [NSPipe pipe];
    task.executableURL = [NSURL fileURLWithPath:executable];
    task.arguments = arguments;
    task.currentDirectoryURL = [NSURL fileURLWithPath:scope];
    task.environment = environment;
    task.standardInput = inPipe;
    task.standardOutput = outPipe;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    if (![task launchAndReturnError:NULL]) return nil;
    BOOL wrote = !input.length || [inPipe.fileHandleForWriting writeData:input error:NULL];
    [inPipe.fileHandleForWriting closeFile];
    NSMutableData *output = [NSMutableData data];
    const NSUInteger limit = 16384;
    const double deadline = NSProcessInfo.processInfo.systemUptime + 2;
    int fd = outPipe.fileHandleForReading.fileDescriptor;
    int flags = fcntl(fd, F_GETFL);
    BOOL eof = NO;
    if (wrote && flags != -1 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) != -1) {
        while (NSProcessInfo.processInfo.systemUptime < deadline && output.length <= limit) {
            if (eof) {
                if (!task.running) break;
                usleep(10000);
                continue;
            }
            struct pollfd reader = { .fd = fd, .events = POLLIN };
            int waited = poll(&reader, 1, 30);
            if (waited < 0 && errno != EINTR) break;
            if (waited <= 0) continue;
            char bytes[2048];
            ssize_t count = read(fd, bytes, sizeof(bytes));
            if (count == 0) eof = YES;
            if (count > 0) [output appendBytes:bytes length:(NSUInteger)count];
            if (count < 0 && errno != EINTR && errno != EAGAIN) break;
        }
    }
    if (task.running) {
        if (kill(task.processIdentifier, SIGKILL) == 0) [task waitUntilExit];
        return nil;
    }
    if (!eof || output.length > limit || task.terminationStatus != 0 ||
        task.terminationReason != NSTaskTerminationReasonExit) return nil;
    return jsonObject(output);
}

static NSDictionary *enrollWithoutMigration(NSString *executable, NSString *scope, NSDictionary *environment,
                                              NSData *input, __typeof__(&invoke) invokeClient, BOOL (^stillTrusted)(void)) {
    NSDictionary *reply = invokeClient(executable, scope, environment, @[@"capabilities", @"--json"], nil);
    NSArray *capabilities = reply[@"capabilities"];
    if (![reply[@"version"] isEqual:@1] || ![reply[@"result"] isEqual:@"capabilities"] ||
        ![capabilities isKindOfClass:NSArray.class] || ![capabilities containsObject:@"integration_no_migrate_v1"] ||
        !stillTrusted()) return nil;
    return invokeClient(executable, scope, environment, @[@"enroll", @"--json", @"--host", @"codex", @"--binding-ref", @"--no-migrate"], input);
}

static BOOL runtimeReady(NSDictionary *runtime, NSDictionary *pin) {
    if (![runtime[@"version"] isEqual:@1] || ![runtime[@"result"] isEqual:@"runtime"]) return NO;
    NSDictionary *client = runtime[@"client"], *store = runtime[@"store"], *server = runtime[@"server"];
    NSDictionary *compatibility = runtime[@"compatibility"];
    for (id object in @[client ?: NSNull.null, store ?: NSNull.null, server ?: NSNull.null, compatibility ?: NSNull.null]) {
        if (![object isKindOfClass:NSDictionary.class]) return NO;
    }
    if (![client[@"version"] isEqual:pin[@"version"]] || ![client[@"build_id"] isEqual:pin[@"buildId"]] ||
        ![store[@"state"] isEqual:@"present"] || ![store[@"schema"] isEqual:client[@"supported_schema"]] ||
        !positiveInteger(client[@"supported_schema"]) || [client[@"supported_schema"] integerValue] < 14 ||
        ![compatibility[@"client_store"] isEqual:@"compatible"]) return NO;
    if ([server[@"state"] isEqual:@"absent"]) return [compatibility[@"server_store"] isEqual:@"not_applicable"];
    return [server[@"state"] isEqual:@"active"] && positiveInteger(server[@"pid"]) && [server[@"version"] isEqual:client[@"version"]] &&
        [server[@"build_id"] isEqual:client[@"build_id"]] && [server[@"schema"] isEqual:store[@"schema"]] &&
        [compatibility[@"server_store"] isEqual:@"compatible"];
}

static NSString *enrollmentResultPath(NSString *results, NSString *session, NSString *scope, NSString *botobHome) {
    NSMutableData *address = [[scope dataUsingEncoding:NSUTF8StringEncoding] mutableCopy];
    const char separator = 0;
    [address appendBytes:&separator length:1];
    [address appendData:[botobHome dataUsingEncoding:NSUTF8StringEncoding]];
    return [results stringByAppendingPathComponent:[NSString stringWithFormat:@"%@-%@.json", session, sha256(address)]];
}

static BOOL publishEnrollmentResult(NSString *results, NSString *session, NSString *scope, NSString *botobHome,
                                    NSString *nonce, long long occurred, NSString *bindingRef) {
    if (!privateDirectory(results) || ![canonical(results) isEqual:results]) return NO;
    NSString *file = enrollmentResultPath(results, session, scope, botobHome);
    NSDictionary *previous = jsonObject(readOwnedFile(file, 16384, NO, YES, 0600));
    id previousTime = previous[@"occurredMs"];
    NSString *name = [@"codex-" stringByAppendingString:session];
    if ([previous[@"version"] isEqual:@2] && [previous[@"sessionId"] isEqual:session] &&
        [previous[@"scope"] isEqual:scope] && [previous[@"botobHome"] isEqual:botobHome] &&
        [previous[@"name"] isEqual:name] && matches(previous[@"bindingRef"], @"[0-9a-f]{32}") &&
        matches(previous[@"nonce"], @"[0-9a-f]{32}") && positiveInteger(previousTime) &&
        [previousTime longLongValue] >= occurred && [previousTime longLongValue] <= nowMs()) return NO;
    NSData *result = [NSJSONSerialization dataWithJSONObject:@{@"version": @2, @"scope": scope, @"sessionId": session,
        @"botobHome": botobHome, @"nonce": nonce, @"name": name,
        @"bindingRef": bindingRef, @"occurredMs": @(occurred)} options:0 error:NULL];
    return result.length > 0 && result.length <= 16384 && [result writeToFile:file options:NSDataWritingAtomic error:NULL];
}

static void run(NSArray<NSString *> *args) {
    if (args.count != 7) return;
    NSString *event = args[1], *session = args[2], *scope = args[3], *candidate = args[4], *timestamp = args[5], *nonce = args[6];
    if (![@[@"SessionStart", @"UserPromptSubmit"] containsObject:event] ||
        !matches(session, @"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}") ||
        !matches(timestamp, @"[0-9]{13}")) return;
    long long occurred = timestamp.longLongValue;
    if (!isFresh(occurred) || !trustedParent(occurred) || ![canonical(scope) isEqualToString:scope] ||
        ![canonical(NSFileManager.defaultManager.currentDirectoryPath) isEqual:scope]) return;
    NSDictionary<NSString *, NSString *> *env = NSProcessInfo.processInfo.environment;
    for (NSString *key in env) {
        if ([key hasPrefix:@"TMB_START_"] || [@[@"CLAUDE_CODE_SESSION_ID", @"CLAUDE_SESSION_ID"] containsObject:key]) return;
    }
    if ([env[@"TMB_UNATTENDED"] isEqual:@"1"] || env[@"TMB_LOCAL_SERVER"] || env[@"TMB_LOCAL_MODEL"] || env[@"TMB_LOCAL_EFFORT"]) return;
    if (env[@"CODEX_THREAD_ID"] && ![env[@"CODEX_THREAD_ID"] isEqual:session]) return;
    NSString *home = canonical(env[@"HOME"]);
    NSString *codexHome = canonical(env[@"CODEX_HOME"] ?: [home stringByAppendingPathComponent:@".codex"]);
    if (!home || !codexHome) return;
    NSString *root = managedRoot();
    NSString *results = [[root stringByAppendingPathComponent:@"enrollment"] stringByAppendingPathComponent:@"results"];
    NSString *botobHome = env[@"BTB_HOME"] ?: [home stringByAppendingPathComponent:@".btb"];
    NSString *rollout = consumeHandoff(results, nonce, @{@"event": event, @"sessionId": session, @"scope": scope,
            @"executable": candidate, @"occurredMs": @(occurred), @"botobHome": botobHome});
    if (!mainRollout(codexHome, session, scope, rollout)) return;
    NSMutableDictionary *childEnv = [@{@"PATH": @"/usr/bin:/bin", @"HOME": home, @"CODEX_HOME": codexHome,
        @"BTB_HOME": botobHome} mutableCopy];
    if (env[@"CODEX_THREAD_ID"]) childEnv[@"CODEX_THREAD_ID"] = session;
    NSData *input = [NSJSONSerialization dataWithJSONObject:@{@"version": @1, @"event": event, @"session_id": session,
        @"role": @"main", @"cwd": scope, @"occurred_ms": @(occurred)} options:0 error:NULL];
    if (!input.length || input.length > 4096) return;
    withWriterLock(botobHome, ^{
        NSDictionary *pin = managedExecutable(root, candidate, botobHome);
        BOOL (^stillTrusted)(void) = ^BOOL{
            return isFresh(occurred) && trustedParent(occurred) && [pin isEqual:managedExecutable(root, candidate, botobHome)] &&
                approvedEnrollment(root, scope, botobHome) && mainRollout(codexHome, session, scope, rollout);
        };
        if (!pin || !stillTrusted() ||
            !runtimeReady(invoke(candidate, scope, childEnv, @[@"runtime", @"--json"], nil), pin) || !stillTrusted()) return;
        NSDictionary *reply = enrollWithoutMigration(candidate, scope, childEnv, input, invoke, stillTrusted);
        NSString *name = [@"codex-" stringByAppendingString:session];
        if (![reply[@"version"] isEqual:@2] || ![reply[@"result"] isEqual:@"enrollment"] || ![reply[@"host_app"] isEqual:@"codex"] ||
            ![reply[@"session_id"] isEqual:session] || ![reply[@"name"] isEqual:name] || reply[@"bound"] != (__bridge id)kCFBooleanTrue ||
            !matches(reply[@"binding_ref"], @"[0-9a-f]{32}")) return;
        publishEnrollmentResult(results, session, scope, botobHome, nonce, occurred, reply[@"binding_ref"]);
    });
}

int main(void) {
    @autoreleasepool {
        umask(077);
        run(NSProcessInfo.processInfo.arguments);
    }
    return 0;
}
