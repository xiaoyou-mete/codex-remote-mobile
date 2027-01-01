// Stdio launcher used by the macOS desktop CLI shim.
// The desktop keeps owning the original CLI process and its lifecycle. The
// observer receives only the four pipe ends plus a minimal environment so it
// can forward bytes and expose a local control socket.
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc < 4) return 2;
    // argv: launcher node observer original-cli cli-arguments...
    struct stat s;
    if (lstat(argv[2], &s) || !S_ISREG(s.st_mode) || s.st_uid != getuid()) return 2;
    const char *home = getenv("HOME");
    const char *dir = getenv("CODEX_LAN_DESKTOP_BRIDGE_DIR");
    if (!home || !dir || !dir[0]) return 2;
    char homeEnv[1024], dirEnv[1024];
    if (snprintf(homeEnv, sizeof(homeEnv), "HOME=%s", home) >= (int)sizeof(homeEnv)) return 2;
    if (snprintf(dirEnv, sizeof(dirEnv), "CODEX_LAN_DESKTOP_BRIDGE_DIR=%s", dir) >= (int)sizeof(dirEnv)) return 2;
    char *env[] = { homeEnv, dirEnv, "PATH=/usr/bin:/bin:/usr/sbin:/sbin", "LANG=zh_CN.UTF-8", NULL };
    char *args[] = { argv[1], argv[2], NULL };
    int in[2], out[2];
    if (pipe(in) || pipe(out)) return 3;
    posix_spawn_file_actions_t actions;
    posix_spawnattr_t attrs;
    if (posix_spawn_file_actions_init(&actions) || posix_spawnattr_init(&attrs) ||
        posix_spawnattr_setflags(&attrs, POSIX_SPAWN_CLOEXEC_DEFAULT) ||
        posix_spawn_file_actions_addinherit_np(&actions, 0) ||
        posix_spawn_file_actions_addinherit_np(&actions, 1) ||
        posix_spawn_file_actions_addinherit_np(&actions, 2) ||
        posix_spawn_file_actions_adddup2(&actions, in[1], 3) ||
        posix_spawn_file_actions_adddup2(&actions, out[0], 4)) return 4;
    pid_t observer;
    if (posix_spawn(&observer, argv[1], &actions, &attrs, args, env)) return 5;
    if (dup2(in[0], 0) < 0 || dup2(out[1], 1) < 0) return 6;
    close(in[0]); close(in[1]); close(out[0]); close(out[1]);
    execv(argv[3], argv + 3);
    return 7;
}
