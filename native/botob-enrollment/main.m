#import <Foundation/Foundation.h>
#import <CommonCrypto/CommonDigest.h>
#include <fcntl.h>
#include <libproc.h>
#include <mach-o/dyld.h>
#include <poll.h>
#include <signal.h>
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
    if (![file isAbsolutePath] || [file containsString:@"\0"]) return nil;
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

static NSData *readFile(NSString *path, NSUInteger limit, BOOL headerOnly, BOOL privateFile) {
    if (!path) return nil;
    int fd = open(path.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return nil;
    struct stat info;
    NSMutableData *data = nil;
    if (fstat(fd, &info) != 0 || !S_ISREG(info.st_mode) || info.st_uid != geteuid() ||
        (info.st_mode & 022) || (privateFile && (info.st_mode & 077)) || (!headerOnly && (NSUInteger)info.st_size > limit)) goto done;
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

static BOOL mainRollout(NSString *home, NSString *session, NSString *scope) {
    NSString *sessions = [home stringByAppendingPathComponent:@"sessions"];
    if (![canonical(sessions) isEqualToString:sessions]) return NO;
    __block BOOL unreadable = NO;
    NSDirectoryEnumerator<NSURL *> *entries = [NSFileManager.defaultManager
        enumeratorAtURL:[NSURL fileURLWithPath:sessions] includingPropertiesForKeys:@[NSURLIsSymbolicLinkKey]
        options:0 errorHandler:^BOOL(__unused NSURL *url, __unused NSError *error) { unreadable = YES; return NO; }];
    NSString *ending = [NSString stringWithFormat:@"-%@.jsonl", session];
    NSString *compressed = [ending stringByAppendingString:@".zst"];
    NSURL *match = nil;
    NSUInteger count = 0;
    for (NSURL *entry in entries) {
        if (++count > 65536) return NO;
        NSNumber *symlink = nil;
        if (![entry getResourceValue:&symlink forKey:NSURLIsSymbolicLinkKey error:NULL]) return NO;
        if (symlink.boolValue) [entries skipDescendants];
        if (![entry.lastPathComponent hasPrefix:@"rollout-"]) continue;
        if ([entry.lastPathComponent hasSuffix:compressed]) return NO;
        if (![entry.lastPathComponent hasSuffix:ending]) continue;
        if (match || symlink.boolValue) return NO;
        match = entry;
    }
    if (unreadable || !match) return NO;
    NSDictionary *record = jsonObject(readFile(match.path, 64 * 1024, YES, NO));
    if (![record[@"type"] isEqual:@"session_meta"] || ![record[@"payload"] isKindOfClass:NSDictionary.class]) return NO;
    NSDictionary *header = record[@"payload"];
    if (![header[@"id"] isEqual:session] || ![header[@"thread_source"] isEqual:@"user"]) return NO;
    for (NSString *field in @[@"parent_thread_id", @"agent_id", @"agent_nickname", @"agent_role"]) {
        if (header[field] && header[field] != NSNull.null) return NO;
    }
    if (![header[@"cwd"] isKindOfClass:NSString.class] || ![canonical(header[@"cwd"]) isEqual:scope]) return NO;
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

static NSDictionary *managedExecutable(NSString *root, NSString *candidate) {
    NSString *selectionFile = [root stringByAppendingPathComponent:[NSString stringWithFormat:@"selection-%@.json", architecture]];
    NSDictionary *selection = jsonObject(readFile(selectionFile, 4096, NO, NO));
    NSString *version = selection[@"version"];
    if (!matches(version, @"[0-9][0-9A-Za-z.+-]{0,127}") || [version containsString:@".."]) return nil;
    NSString *stage = [root stringByAppendingPathComponent:[NSString stringWithFormat:@"%@-%@", version, architecture]];
    if (!privateDirectory(stage) || ![canonical(stage) isEqualToString:stage]) return nil;
    NSString *executable = [stage stringByAppendingPathComponent:@"btb"];
    if (![candidate isEqualToString:executable] || ![canonical(candidate) isEqualToString:executable]) return nil;
    NSDictionary *metadata = jsonObject(readFile([stage stringByAppendingPathComponent:@"release.json"], 65536, NO, YES));
    NSString *digest = metadata[@"executableSha256"];
    if (![metadata[@"version"] isEqual:version] || ![metadata[@"arch"] isEqual:architecture] ||
        !matches(metadata[@"commit"], @"[0-9a-f]{40}") || !matches(digest, @"[0-9a-f]{64}")) return nil;
    NSData *bytes = readFile(executable, 32 * 1024 * 1024, NO, YES);
    return bytes.length && access(executable.fileSystemRepresentation, X_OK) == 0 && [sha256(bytes) isEqual:digest] ? metadata : nil;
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
        kill(task.processIdentifier, SIGKILL);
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

static BOOL runtimeReady(NSDictionary *runtime, NSDictionary *metadata) {
    if (![runtime[@"version"] isEqual:@1] || ![runtime[@"result"] isEqual:@"runtime"]) return NO;
    NSDictionary *client = runtime[@"client"], *store = runtime[@"store"], *server = runtime[@"server"];
    NSDictionary *compatibility = runtime[@"compatibility"];
    for (id object in @[client ?: NSNull.null, store ?: NSNull.null, server ?: NSNull.null, compatibility ?: NSNull.null]) {
        if (![object isKindOfClass:NSDictionary.class]) return NO;
    }
    if (![client[@"version"] isEqual:metadata[@"version"]] || ![client[@"build_id"] isEqual:metadata[@"commit"]] ||
        ![store[@"state"] isEqual:@"present"] || ![store[@"schema"] isEqual:client[@"supported_schema"]] ||
        ![client[@"supported_schema"] isKindOfClass:NSNumber.class] || [client[@"supported_schema"] integerValue] < 14 ||
        ![compatibility[@"client_store"] isEqual:@"compatible"]) return NO;
    if ([server[@"state"] isEqual:@"absent"]) return [compatibility[@"server_store"] isEqual:@"not_applicable"];
    return [server[@"state"] isEqual:@"active"] && [server[@"version"] isEqual:client[@"version"]] &&
        [server[@"build_id"] isEqual:client[@"build_id"]] && [server[@"schema"] isEqual:store[@"schema"]] &&
        [compatibility[@"server_store"] isEqual:@"compatible"];
}

__attribute__((unused))
static void run(NSArray<NSString *> *args) {
    if (args.count != 6) return;
    NSString *event = args[1], *session = args[2], *scope = args[3], *candidate = args[4], *timestamp = args[5];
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
    if (env[@"CODEX_THREAD_ID"] && ![env[@"CODEX_THREAD_ID"] isEqual:session]) return;
    NSString *home = canonical(env[@"HOME"]);
    NSString *codexHome = canonical(env[@"CODEX_HOME"] ?: [home stringByAppendingPathComponent:@".codex"]);
    if (!home || !codexHome || !mainRollout(codexHome, session, scope)) return;
    NSString *root = managedRoot();
    NSString *authorityDir = [root stringByAppendingPathComponent:@"enrollment"];
    NSString *results = [authorityDir stringByAppendingPathComponent:@"results"];
    NSDictionary *metadata = managedExecutable(root, candidate);
    if (!privateDirectory(results) || !metadata || !isFresh(occurred) || !trustedParent(occurred)) return;
    NSMutableDictionary *childEnv = [@{@"PATH": @"/usr/bin:/bin", @"HOME": home, @"CODEX_HOME": codexHome} mutableCopy];
    if (env[@"CODEX_THREAD_ID"]) childEnv[@"CODEX_THREAD_ID"] = session;
    if (env[@"BTB_HOME"]) {
        NSString *botobHome = canonical(env[@"BTB_HOME"]);
        if (!botobHome) return;
        childEnv[@"BTB_HOME"] = botobHome;
    }
    NSData *input = [NSJSONSerialization dataWithJSONObject:@{@"version": @1, @"event": event, @"session_id": session,
        @"role": @"main", @"cwd": scope, @"occurred_ms": @(occurred)} options:0 error:NULL];
    if (!input.length || input.length > 4096) return;
    if (!runtimeReady(invoke(candidate, scope, childEnv, @[@"runtime", @"--json"], nil), metadata) ||
        ![metadata isEqual:managedExecutable(root, candidate)] || !isFresh(occurred) || !trustedParent(occurred)) return;
    NSDictionary *reply = enrollWithoutMigration(candidate, scope, childEnv, input, invoke, ^BOOL{
        return isFresh(occurred) && trustedParent(occurred) && [metadata isEqual:managedExecutable(root, candidate)];
    });
    NSString *name = [@"codex-" stringByAppendingString:session];
    if (![reply[@"version"] isEqual:@2] || ![reply[@"result"] isEqual:@"enrollment"] || ![reply[@"host_app"] isEqual:@"codex"] ||
        ![reply[@"session_id"] isEqual:session] || ![reply[@"name"] isEqual:name] || reply[@"bound"] != (__bridge id)kCFBooleanTrue ||
        !matches(reply[@"binding_ref"], @"[0-9a-f]{32}")) return;
    NSData *result = [NSJSONSerialization dataWithJSONObject:@{@"version": @1, @"scope": scope, @"sessionId": session,
        @"name": name, @"bindingRef": reply[@"binding_ref"], @"occurredMs": @(occurred)} options:0 error:NULL];
    NSString *file = [results stringByAppendingPathComponent:
        [NSString stringWithFormat:@"%@-%@.json", session, sha256([scope dataUsingEncoding:NSUTF8StringEncoding])]];
    umask(077);
    [result writeToFile:file options:NSDataWritingAtomic error:NULL];
}

int main(void) {
    // Keep the marker in the shipped artifact while enrollment can start a migrating server.
    return 0;
}
