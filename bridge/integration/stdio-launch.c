// Test-only stdio plumbing for a fresh disposable native launch.
// The desktop continues to own the original CLI process and its lifecycle.
// The optional relay gets only the test directory, PATH and four pipe ends.
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

int main(int argc, char **argv) {
    const char *root=getenv("CODEX_HOME");
    const char *prefix="/private/tmp/codex-lan-probe-";
    struct stat s;
    if (argc<4 || !root || strncmp(root,prefix,strlen(prefix)) ||
        strlen(root)!=strlen(prefix)+6 || strchr(root+strlen(prefix),'/') ||
        lstat(root,&s) || !S_ISDIR(s.st_mode) || (s.st_mode & 0777)!=0700 || s.st_uid!=getuid()) return 2;
    // argv is launcher, node, observer, original Codex CLI, CLI arguments...
    char dir[128];
    snprintf(dir,sizeof(dir),"CODEX_HOME=%s",root);
    char *env[]={dir,"PATH=/usr/bin:/bin",NULL};
    char *args[]={argv[1],argv[2],NULL};
    int in[2],out[2];
    if (pipe(in)||pipe(out))return 3;
    posix_spawn_file_actions_t actions;
    posix_spawnattr_t attrs;
    if (posix_spawn_file_actions_init(&actions)||posix_spawnattr_init(&attrs)||
        posix_spawnattr_setflags(&attrs,POSIX_SPAWN_CLOEXEC_DEFAULT)||
        posix_spawn_file_actions_addinherit_np(&actions,0)||
        posix_spawn_file_actions_addinherit_np(&actions,1)||
        posix_spawn_file_actions_addinherit_np(&actions,2)||
        posix_spawn_file_actions_adddup2(&actions,in[1],3)||
        posix_spawn_file_actions_adddup2(&actions,out[0],4))return 4;
    pid_t observer;
    if(posix_spawn(&observer,argv[1],&actions,&attrs,args,env))return 5;
    if(dup2(in[0],0)<0||dup2(out[1],1)<0)return 6;
    close(in[0]);close(in[1]);close(out[0]);close(out[1]);
    execv(argv[3],argv+3);
    return 7;
}
