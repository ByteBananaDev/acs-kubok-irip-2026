/*
 * uss-tap - record what a running process reads from and writes to one device.
 *
 * Purpose: capture the USS exchange between the *legacy* CUAC and the drives on
 * a host that has neither strace nor Python.  The tool only observes system
 * calls of the running controller (ptrace); it never opens the serial device
 * itself, so it is not a second USS master.
 *
 * Output: the JSONL capture format of acs-cuac-service
 * (docs/CUAC_CAPTURE_FORMAT.md), one record per read()/write():
 *
 *   {"ts": 1760000000.123456, "direction": "tx", "data_hex": "0212...", ...}
 *
 * With --tcp-out FILE the requests and replies the process exchanges with its
 * TCP clients are recorded as well (same clock, separate file), so that a
 * serial telegram can be paired with the state the controller reported for it.
 *
 * Build (static, no dependencies):  musl-gcc -static -O2 -o uss-tap uss_tap.c
 * Needs Linux >= 5.3 (PTRACE_GET_SYSCALL_INFO) and root.
 *
 * If this tool dies for any reason the kernel detaches the traced process and
 * it simply keeps running.
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ptrace.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#ifndef PTRACE_SEIZE
#define PTRACE_SEIZE 0x4206
#endif
#ifndef PTRACE_INTERRUPT
#define PTRACE_INTERRUPT 0x4207
#endif
#ifndef PTRACE_LISTEN
#define PTRACE_LISTEN 0x4208
#endif
#define TAP_GET_SYSCALL_INFO 0x420e
#define TAP_O_TRACESYSGOOD 0x00000001
#define TAP_O_TRACECLONE 0x00000008
#define TAP_EVENT_STOP 128
#define TAP_INFO_ENTRY 1
#define TAP_INFO_EXIT 2
#define ARCH_X86_64 0xC000003Eu
#define ARCH_I386 0x40000003u

struct tap_syscall_info {
    uint8_t op;
    uint8_t pad[3];
    uint32_t arch;
    uint64_t instruction_pointer;
    uint64_t stack_pointer;
    union {
        struct { uint64_t nr; uint64_t args[6]; } entry;
        struct { int64_t rval; uint8_t is_error; } exit;
    } u;
};

enum { K_NONE = 0, K_READ, K_WRITE, K_READV, K_WRITEV, K_CLOSE, K_IOCTL };
enum { FD_UNKNOWN = 0, FD_SERIAL, FD_SOCKET, FD_OTHER };

#define MAX_THREADS 256
#define MAX_FDS 16
#define MAX_DATA 65536
#define FD_TABLE 4096

struct thread {
    pid_t tid;
    int kind;            /* syscall being executed, K_NONE when not of interest */
    int channel;         /* FD_SERIAL or FD_SOCKET */
    int fd;
    uint64_t buf;
    uint64_t count;
    uint32_t arch;
};

static struct thread threads[MAX_THREADS];
static int thread_count;
static int watched[MAX_FDS];
static int watched_count;
static volatile sig_atomic_t stop_requested;
static FILE *out;
static FILE *tcp_out;                 /* NULL: sockets are not recorded */
static pid_t traced_pid;
static const char *device_path = "/dev/ttyS0";
static unsigned char fd_class[FD_TABLE];
static unsigned long calls_tx, calls_rx, bytes_tx, bytes_rx, dropped;
static unsigned long tcp_calls_tx, tcp_calls_rx, tcp_bytes_tx, tcp_bytes_rx;

/* ioctl() calls on the serial line: which requests, with which modem-line
 * mask.  Tells whether the controller drives RTS/DTR around its telegrams. */
#define MAX_IOCTLS 32
static struct { unsigned long request; long value; int has_value; unsigned long count; } ioctls[MAX_IOCTLS];
static int ioctl_kinds;
static unsigned long ioctl_overflow;

static const char *ioctl_name(unsigned long request) {
    switch (request) {
        case 0x5401: return "TCGETS";     case 0x5402: return "TCSETS";
        case 0x5403: return "TCSETSW";    case 0x5404: return "TCSETSF";
        case 0x5409: return "TCSBRK";     case 0x540B: return "TCFLSH";
        case 0x540C: return "TIOCEXCL";   case 0x5411: return "TIOCOUTQ";
        case 0x5415: return "TIOCMGET";   case 0x5416: return "TIOCMBIS";
        case 0x5417: return "TIOCMBIC";   case 0x5418: return "TIOCMSET";
        case 0x541B: return "FIONREAD";   case 0x542F: return "TIOCSRS485";
        default: return "?";
    }
}

static void note_ioctl(unsigned long request, long value, int has_value) {
    for (int i = 0; i < ioctl_kinds; i++)
        if (ioctls[i].request == request && ioctls[i].has_value == has_value
            && (!has_value || ioctls[i].value == value)) { ioctls[i].count++; return; }
    if (ioctl_kinds >= MAX_IOCTLS) { ioctl_overflow++; return; }
    ioctls[ioctl_kinds].request = request;
    ioctls[ioctl_kinds].value = value;
    ioctls[ioctl_kinds].has_value = has_value;
    ioctls[ioctl_kinds].count = 1;
    ioctl_kinds++;
}

static void on_signal(int signum) { (void)signum; stop_requested = 1; }
static void on_tick(int signum) { (void)signum; }

static double now_wall(void) {
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

static double now_mono(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

static struct thread *find_thread(pid_t tid) {
    for (int i = 0; i < thread_count; i++)
        if (threads[i].tid == tid) return &threads[i];
    return NULL;
}

static struct thread *add_thread(pid_t tid) {
    struct thread *t = find_thread(tid);
    if (t) return t;
    if (thread_count >= MAX_THREADS) return NULL;
    t = &threads[thread_count++];
    memset(t, 0, sizeof(*t));
    t->tid = tid;
    return t;
}

static void remove_thread(pid_t tid) {
    for (int i = 0; i < thread_count; i++)
        if (threads[i].tid == tid) { threads[i] = threads[--thread_count]; return; }
}

static int is_watched(int fd) {
    for (int i = 0; i < watched_count; i++)
        if (watched[i] == fd) return 1;
    return 0;
}

/* What is this descriptor of the traced process?  Looked up once per
 * descriptor and forgotten when the process closes it. */
static int classify_fd(int fd) {
    if (is_watched(fd)) return FD_SERIAL;
    if (!tcp_out || fd < 0) return FD_OTHER;
    if (fd < FD_TABLE && fd_class[fd] != FD_UNKNOWN) return fd_class[fd];
    char link[64], target[256];
    snprintf(link, sizeof(link), "/proc/%d/fd/%d", (int)traced_pid, fd);
    ssize_t n = readlink(link, target, sizeof(target) - 1);
    int kind = FD_OTHER;
    if (n > 0) {
        target[n] = 0;
        if (strcmp(target, device_path) == 0) kind = FD_SERIAL;
        else if (strncmp(target, "socket:", 7) == 0) kind = FD_SOCKET;
    }
    if (fd < FD_TABLE) fd_class[fd] = (unsigned char)kind;
    return kind;
}

/* Which syscall is it?  Numbers differ between a 64-bit and a 32-bit tracee. */
static int classify(uint32_t arch, uint64_t nr) {
    if (arch == ARCH_X86_64) {
        switch (nr) { case 0: return K_READ; case 1: return K_WRITE;
                      case 19: return K_READV; case 20: return K_WRITEV;
                      case 45: return K_READ;      /* recvfrom: recv() on a socket */
                      case 44: return K_WRITE;     /* sendto:   send() on a socket */
                      case 3: return K_CLOSE; case 16: return K_IOCTL; }
    } else if (arch == ARCH_I386) {
        switch (nr) { case 3: return K_READ; case 4: return K_WRITE;
                      case 145: return K_READV; case 146: return K_WRITEV;
                      case 6: return K_CLOSE; case 54: return K_IOCTL; }
    }
    return K_NONE;
}

static ssize_t peek(pid_t tid, uint64_t address, void *buffer, size_t length) {
    struct iovec local = { buffer, length };
    struct iovec remote = { (void *)(uintptr_t)address, length };
    return process_vm_readv(tid, &local, 1, &remote, 1, 0);
}

static void emit(struct thread *t, int tx, const unsigned char *data, size_t length, const char *name) {
    static const char digits[] = "0123456789abcdef";
    static char hex[MAX_DATA * 2 + 1];
    for (size_t i = 0; i < length; i++) {
        hex[2 * i] = digits[data[i] >> 4];
        hex[2 * i + 1] = digits[data[i] & 15];
    }
    hex[2 * length] = 0;
    FILE *sink = (t->channel == FD_SOCKET) ? tcp_out : out;
    fprintf(sink, "{\"ts\": %.6f, \"direction\": \"%s\", \"data_hex\": \"%s\", \"fd\": %d, \"tid\": %d, "
                  "\"syscall\": \"%s\", \"channel\": \"%s\", \"source\": \"uss-tap\"}\n",
            now_wall(), tx ? "tx" : "rx", hex, t->fd, (int)t->tid, name,
            t->channel == FD_SOCKET ? "tcp" : "serial");
    fflush(sink);
    if (t->channel == FD_SOCKET) {
        if (tx) { tcp_calls_tx++; tcp_bytes_tx += length; } else { tcp_calls_rx++; tcp_bytes_rx += length; }
    } else if (tx) { calls_tx++; bytes_tx += length; } else { calls_rx++; bytes_rx += length; }
}

static void on_syscall_exit(struct thread *t, int64_t rval) {
    static unsigned char data[MAX_DATA];
    if (rval <= 0) return;
    size_t length = (size_t)rval;
    if (length > MAX_DATA) length = MAX_DATA;
    int tx = (t->kind == K_WRITE || t->kind == K_WRITEV);
    if (t->kind == K_READ || t->kind == K_WRITE) {
        if (peek(t->tid, t->buf, data, length) != (ssize_t)length) { dropped++; return; }
        emit(t, tx, data, length, tx ? "write" : "read");
        return;
    }
    /* readv / writev: walk the iovec array of the tracee. */
    size_t done = 0;
    int wide = (t->arch == ARCH_X86_64);
    for (uint64_t i = 0; i < t->count && i < 64 && done < length; i++) {
        uint64_t base, size;
        if (wide) {
            uint64_t pair[2];
            if (peek(t->tid, t->buf + i * 16, pair, 16) != 16) { dropped++; return; }
            base = pair[0]; size = pair[1];
        } else {
            uint32_t pair[2];
            if (peek(t->tid, t->buf + i * 8, pair, 8) != 8) { dropped++; return; }
            base = pair[0]; size = pair[1];
        }
        if (size > length - done) size = length - done;
        if (size && peek(t->tid, base, data + done, size) != (ssize_t)size) { dropped++; return; }
        done += size;
    }
    emit(t, tx, data, done, tx ? "writev" : "readv");
}

static int on_syscall_stop(struct thread *t) {
    struct tap_syscall_info info;
    memset(&info, 0, sizeof(info));
    long got = ptrace(TAP_GET_SYSCALL_INFO, t->tid, (void *)sizeof(info), &info);
    if (got < 0) return -1;
    if (info.op == TAP_INFO_ENTRY) {
        t->kind = K_NONE;
        int kind = classify(info.arch, info.u.entry.nr);
        int fd = (int)info.u.entry.args[0];
        if (kind == K_CLOSE) {
            if (fd >= 0 && fd < FD_TABLE) fd_class[fd] = FD_UNKNOWN;
            return 0;
        }
        int channel = (kind != K_NONE) ? classify_fd(fd) : FD_OTHER;
        if (kind == K_IOCTL) {
            if (channel == FD_SERIAL) {
                unsigned long request = (unsigned long)(info.u.entry.args[1] & 0xFFFFFFFFu);
                int mask = 0, has_value = 0;
                /* The modem-line requests pass a pointer to an int mask. */
                if ((request == 0x5416 || request == 0x5417 || request == 0x5418)
                    && peek(t->tid, info.u.entry.args[2], &mask, sizeof(mask)) == (ssize_t)sizeof(mask))
                    has_value = 1;
                note_ioctl(request, mask, has_value);
            }
            return 0;
        }
        if (channel == FD_SERIAL || channel == FD_SOCKET) {
            t->kind = kind;
            t->channel = channel;
            t->arch = info.arch;
            t->fd = (int)info.u.entry.args[0];
            t->buf = info.u.entry.args[1];
            t->count = info.u.entry.args[2];
        }
    } else if (info.op == TAP_INFO_EXIT) {
        if (t->kind != K_NONE) on_syscall_exit(t, info.u.exit.rval);
        t->kind = K_NONE;
    }
    return 0;
}

static pid_t find_pid_by_name(const char *name) {
    DIR *dir = opendir("/proc");
    if (!dir) return -1;
    struct dirent *entry;
    pid_t found = -1;
    int matches = 0;
    while ((entry = readdir(dir)) != NULL) {
        char *end;
        long pid = strtol(entry->d_name, &end, 10);
        if (*end || pid <= 0) continue;
        char path[64], comm[64] = "";
        snprintf(path, sizeof(path), "/proc/%ld/comm", pid);
        FILE *f = fopen(path, "r");
        if (!f) continue;
        if (fgets(comm, sizeof(comm), f)) comm[strcspn(comm, "\n")] = 0;
        fclose(f);
        if (strcmp(comm, name) == 0) { found = (pid_t)pid; matches++; }
    }
    closedir(dir);
    return matches == 1 ? found : (matches ? -2 : -1);
}

static void find_fds(pid_t pid, const char *device) {
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/fd", (int)pid);
    DIR *dir = opendir(path);
    if (!dir) return;
    struct dirent *entry;
    while ((entry = readdir(dir)) != NULL) {
        char *end;
        long fd = strtol(entry->d_name, &end, 10);
        if (*end) continue;
        char link[512], target[512];
        snprintf(link, sizeof(link), "/proc/%d/fd/%ld", (int)pid, fd);
        ssize_t n = readlink(link, target, sizeof(target) - 1);
        if (n <= 0) continue;
        target[n] = 0;
        if (strcmp(target, device) == 0 && watched_count < MAX_FDS) watched[watched_count++] = (int)fd;
    }
    closedir(dir);
}

static int attach_all(pid_t pid) {
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/task", (int)pid);
    /* Threads may appear while we walk the list: repeat until nothing is new. */
    for (int pass = 0; pass < 8; pass++) {
        int added = 0;
        DIR *dir = opendir(path);
        if (!dir) return -1;
        struct dirent *entry;
        while ((entry = readdir(dir)) != NULL) {
            char *end;
            long tid = strtol(entry->d_name, &end, 10);
            if (*end || tid <= 0 || find_thread((pid_t)tid)) continue;
            if (ptrace(PTRACE_SEIZE, (pid_t)tid, 0, (void *)(long)(TAP_O_TRACESYSGOOD | TAP_O_TRACECLONE)) < 0) {
                if (errno == ESRCH) continue;
                fprintf(stderr, "uss-tap: cannot attach to thread %ld: %s\n", tid, strerror(errno));
                closedir(dir);
                return -1;
            }
            add_thread((pid_t)tid);
            ptrace(PTRACE_INTERRUPT, (pid_t)tid, 0, 0);
            added++;
        }
        closedir(dir);
        if (!added) break;
    }
    return thread_count > 0 ? 0 : -1;
}

static void detach_all(void) {
    /* Ask every thread to stop, then let each one go at the first stop it
     * reports.  Any ptrace-stop is good enough to detach from, so no thread
     * is held longer than it takes to answer. */
    for (int i = 0; i < thread_count; i++)
        ptrace(PTRACE_INTERRUPT, threads[i].tid, 0, 0);
    double deadline = now_mono() + 2.0;
    while (thread_count > 0 && now_mono() < deadline) {
        int status = 0;
        pid_t tid = waitpid(-1, &status, __WALL);
        if (tid < 0) {
            if (errno == EINTR) continue;        /* the 100 ms tick */
            break;
        }
        if (WIFSTOPPED(status)) {
            int stopsig = WSTOPSIG(status), event = status >> 16;
            int sig = (event == 0 && stopsig != (SIGTRAP | 0x80)) ? stopsig : 0;   /* hand a real signal over */
            ptrace(PTRACE_DETACH, tid, 0, (void *)(long)sig);
        }
        remove_thread(tid);
    }
    /* Whatever is left is released by the kernel when this process exits. */
    for (int i = 0; i < thread_count; i++)
        ptrace(PTRACE_DETACH, threads[i].tid, 0, 0);
    thread_count = 0;
}

static void usage(void) {
    fprintf(stderr,
        "usage: uss-tap [--pid PID | --name cuac] [--device /dev/ttyS0] [--fd N] [--seconds 20] [--out FILE]\n"
        "               [--tcp-out FILE]\n"
        "Records read()/write() of a running process on one device as JSONL.  Observes only.\n"
        "--tcp-out also records what the process exchanges with its TCP clients.\n");
}

int main(int argc, char **argv) {
    pid_t pid = 0;
    const char *name = "cuac";
    const char *device = "/dev/ttyS0";
    const char *out_path = NULL;
    const char *tcp_path = NULL;
    double seconds = 20.0;

    for (int i = 1; i < argc; i++) {
        const char *arg = argv[i];
        const char *value = (i + 1 < argc) ? argv[i + 1] : NULL;
        if (!strcmp(arg, "--pid") && value) { pid = (pid_t)atoi(value); i++; }
        else if (!strcmp(arg, "--name") && value) { name = value; i++; }
        else if (!strcmp(arg, "--device") && value) { device = value; i++; }
        else if (!strcmp(arg, "--fd") && value) { if (watched_count < MAX_FDS) watched[watched_count++] = atoi(value); i++; }
        else if (!strcmp(arg, "--seconds") && value) { seconds = atof(value); i++; }
        else if (!strcmp(arg, "--out") && value) { out_path = value; i++; }
        else if (!strcmp(arg, "--tcp-out") && value) { tcp_path = value; i++; }
        else { usage(); return 2; }
    }
    if (seconds <= 0 || seconds > 3600) { fprintf(stderr, "uss-tap: --seconds must be 1..3600\n"); return 2; }
    if (pid <= 0) {
        pid = find_pid_by_name(name);
        if (pid == -2) { fprintf(stderr, "uss-tap: more than one process named '%s'; use --pid\n", name); return 2; }
        if (pid <= 0) { fprintf(stderr, "uss-tap: no process named '%s'\n", name); return 2; }
    }
    if (pid == getpid()) { fprintf(stderr, "uss-tap: refusing to trace myself\n"); return 2; }
    traced_pid = pid;
    device_path = device;
    if (!watched_count) find_fds(pid, device);
    if (!watched_count) {
        fprintf(stderr, "uss-tap: pid %d has %s not open (run as root?)\n", (int)pid, device);
        return 2;
    }
    out = out_path ? fopen(out_path, "w") : stdout;
    if (!out) { fprintf(stderr, "uss-tap: cannot write %s: %s\n", out_path, strerror(errno)); return 2; }
    if (tcp_path) {
        tcp_out = fopen(tcp_path, "w");
        if (!tcp_out) { fprintf(stderr, "uss-tap: cannot write %s: %s\n", tcp_path, strerror(errno)); return 2; }
    }

    struct sigaction action;
    memset(&action, 0, sizeof(action));
    action.sa_handler = on_signal;
    sigaction(SIGINT, &action, NULL);
    sigaction(SIGTERM, &action, NULL);
    sigaction(SIGHUP, &action, NULL);
    action.sa_handler = on_tick;
    sigaction(SIGALRM, &action, NULL);          /* no SA_RESTART: wakes waitpid() */
    struct itimerval tick = { {0, 100000}, {0, 100000} };
    setitimer(ITIMER_REAL, &tick, NULL);

    if (attach_all(pid) < 0) {
        fprintf(stderr, "uss-tap: cannot attach to pid %d: %s\n", (int)pid, strerror(errno));
        detach_all();
        return 1;
    }
    fprintf(stderr, "uss-tap: pid %d, %d thread(s), fd", (int)pid, thread_count);
    for (int i = 0; i < watched_count; i++) fprintf(stderr, " %d", watched[i]);
    fprintf(stderr, " (%s), %.0f s\n", device, seconds);

    double started = now_mono();
    int failed = 0;
    while (!stop_requested && thread_count > 0 && now_mono() - started < seconds) {
        int status = 0;
        pid_t tid = waitpid(-1, &status, __WALL);
        if (tid < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (WIFEXITED(status) || WIFSIGNALED(status)) { remove_thread(tid); continue; }
        if (!WIFSTOPPED(status)) continue;
        struct thread *t = add_thread(tid);       /* a thread created by clone arrives here too */
        int sig = WSTOPSIG(status), event = status >> 16;
        if (sig == (SIGTRAP | 0x80)) {
            if (t && on_syscall_stop(t) < 0 && errno != ESRCH) {
                fprintf(stderr, "uss-tap: PTRACE_GET_SYSCALL_INFO failed: %s (kernel older than 5.3?)\n",
                        strerror(errno));
                failed = 1;
                ptrace(PTRACE_SYSCALL, tid, 0, 0);
                break;
            }
            ptrace(PTRACE_SYSCALL, tid, 0, 0);
        } else if (event == TAP_EVENT_STOP) {
            if (sig == SIGSTOP || sig == SIGTSTP || sig == SIGTTIN || sig == SIGTTOU)
                ptrace(PTRACE_LISTEN, tid, 0, 0);           /* group stop: stay stopped */
            else
                ptrace(PTRACE_SYSCALL, tid, 0, 0);          /* our interrupt / new thread */
        } else if (event != 0) {
            ptrace(PTRACE_SYSCALL, tid, 0, 0);              /* clone event */
        } else {
            ptrace(PTRACE_SYSCALL, tid, 0, (void *)(long)sig);  /* deliver the signal untouched */
        }
    }
    detach_all();                               /* the tick keeps waitpid() from blocking forever */
    struct itimerval off = { {0, 0}, {0, 0} };
    setitimer(ITIMER_REAL, &off, NULL);
    if (out != stdout) fclose(out);
    if (tcp_out) {
        fclose(tcp_out);
        fprintf(stderr, "uss-tap: tcp: sent %lu call(s) %lu byte(s), received %lu call(s) %lu byte(s)\n",
                tcp_calls_tx, tcp_bytes_tx, tcp_calls_rx, tcp_bytes_rx);
    }
    fprintf(stderr, "uss-tap: detached after %.1f s; tx %lu call(s) %lu byte(s), rx %lu call(s) %lu byte(s)%s\n",
            now_mono() - started, calls_tx, bytes_tx, calls_rx, bytes_rx, dropped ? " (some buffers unreadable)" : "");
    if (dropped) fprintf(stderr, "uss-tap: %lu buffer(s) could not be read\n", dropped);
    if (!ioctl_kinds) {
        fprintf(stderr, "uss-tap: ioctl on the serial line: none\n");
    } else {
        fprintf(stderr, "uss-tap: ioctl on the serial line:");
        for (int i = 0; i < ioctl_kinds; i++) {
            fprintf(stderr, " %s(0x%lX)", ioctl_name(ioctls[i].request), ioctls[i].request);
            if (ioctls[i].has_value) fprintf(stderr, "=0x%lX", (unsigned long)ioctls[i].value);
            fprintf(stderr, " x%lu;", ioctls[i].count);
        }
        if (ioctl_overflow) fprintf(stderr, " ... and %lu more", ioctl_overflow);
        fprintf(stderr, "\n");
    }
    return failed ? 1 : 0;
}
