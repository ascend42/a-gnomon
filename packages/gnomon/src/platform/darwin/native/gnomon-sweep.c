#include <libproc.h>
#include <sys/proc_info.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
extern int sandbox_check(pid_t pid, const char *op, int type, ...);
int main(int argc, char **argv) {
  if (argc != 3) return 2;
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
    int m = sandbox_check(pids[i], "file-read-data", 1, argv[1]);
    int c = sandbox_check(pids[i], "file-read-data", 1, argv[2]);
    printf("%d %u %u %llu %d %d\n", pids[i], bi.pbi_ppid, bi.pbi_pgid,
      (unsigned long long)bi.pbi_start_tvsec * 1000000ULL + (unsigned long long)bi.pbi_start_tvusec, m, c);
  }
  return 0;
}
