/* Kernel counters for the benchmark's own Electron process tree. */
#include <inttypes.h>
#include <libproc.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

int main(int argc, char **argv) {
    mach_timebase_info_data_t clock;
    if (mach_timebase_info(&clock) != KERN_SUCCESS || !clock.denom) return 2;
    for (int i = 1; i < argc; i++) {
        int pid = atoi(argv[i]);
        if (pid <= 0) return 2;
        struct rusage_info_v0 usage;
        if (proc_pid_rusage(pid, RUSAGE_INFO_V0, (rusage_info_t *)&usage) != 0) continue;
        uint64_t cpu_ns = (long double)(usage.ri_user_time + usage.ri_system_time) * clock.numer / clock.denom;
        printf("%d,%" PRIu64 ",%" PRIu64 ",%" PRIu64 ",%" PRIu64 "\n",
            pid, usage.ri_proc_start_abstime, cpu_ns,
            usage.ri_pkg_idle_wkups, usage.ri_resident_size);
    }
    return 0;
}
