#include <libproc.h>
#include <sys/proc_info.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
extern int sandbox_check(pid_t pid, const char *op, int type, ...);
static unsigned long long start_us(const struct proc_bsdinfo *bi) {
  return (unsigned long long)bi->pbi_start_tvsec * 1000000ULL + (unsigned long long)bi->pbi_start_tvusec;
}
/* list <marker> <control>: pid ppid pgid startUs marker control, one line per process of this uid */
static int list(const char *marker, const char *control) {
  int n = proc_listallpids(NULL, 0);
  if (n <= 0) return 3;
  int cap = n + 512;
  pid_t *pids = calloc((size_t)cap, sizeof(pid_t));
  if (!pids) return 4;
  n = proc_listallpids(pids, cap * (int)sizeof(pid_t));
  if (n <= 0) return 3;
  uid_t me = getuid();
  for (int i = 0; i < n; i++) {
    struct proc_bsdinfo bi;
    if (pids[i] <= 0) continue;
    if (proc_pidinfo(pids[i], PROC_PIDTBSDINFO, 0, &bi, sizeof bi) != (int)sizeof bi) continue;
    if (bi.pbi_uid != me) continue;
    int m = sandbox_check(pids[i], "file-read-data", 1, marker);
    int c = sandbox_check(pids[i], "file-read-data", 1, control);
    printf("%d %u %u %llu %d %d\n", pids[i], bi.pbi_ppid, bi.pbi_pgid, start_us(&bi), m, c);
  }
  return 0;
}
/*
 * kill <marker> <control> <pid> <startUs> [<pid> <startUs> ...]: for each target, re-read its start time and both
 * sandbox_check answers IMMEDIATELY before kill(2) and SIGKILL it only on an exact match (this uid, the same start
 * time, marker denied, control allowed). One line per target: "killed <pid> <startUs>" or "skip <pid> <why>".
 */
static int killop(int argc, char **argv) {
  if (argc < 6 || (argc - 4) % 2 != 0 || (argc - 4) / 2 > 4096) return 2;
  uid_t me = getuid();
  pid_t self = getpid();
  for (int i = 4; i + 1 < argc; i += 2) {
    char *e1 = NULL, *e2 = NULL;
    long pid = strtol(argv[i], &e1, 10);
    unsigned long long want = strtoull(argv[i + 1], &e2, 10);
    if (!e1 || *e1 || !e2 || *e2 || pid <= 1 || pid == self || pid == getppid()) { printf("skip %s bad-target\n", argv[i]); continue; }
    struct proc_bsdinfo bi;
    if (proc_pidinfo((pid_t)pid, PROC_PIDTBSDINFO, 0, &bi, sizeof bi) != (int)sizeof bi) { printf("skip %ld gone\n", pid); continue; }
    if (bi.pbi_uid != me) { printf("skip %ld uid\n", pid); continue; }
    if (start_us(&bi) != want) { printf("skip %ld start\n", pid); continue; }
    if (sandbox_check((pid_t)pid, "file-read-data", 1, argv[2]) != 1) { printf("skip %ld marker\n", pid); continue; }
    if (sandbox_check((pid_t)pid, "file-read-data", 1, argv[3]) != 0) { printf("skip %ld control\n", pid); continue; }
    if (kill((pid_t)pid, SIGKILL) != 0) { printf("skip %ld kill\n", pid); continue; }
    printf("killed %ld %llu\n", pid, want);
  }
  return 0;
}
int main(int argc, char **argv) {
  if (argc == 4 && strcmp(argv[1], "list") == 0) return list(argv[2], argv[3]);
  if (argc >= 6 && strcmp(argv[1], "kill") == 0) return killop(argc, argv);
  return 2;
}
