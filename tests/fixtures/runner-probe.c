#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/statvfs.h>
#include <unistd.h>

static int blocked(int family, const char *ip) {
    struct sockaddr_in v4 = { .sin_family = AF_INET, .sin_port = htons(80) };
    struct sockaddr_in6 v6 = { .sin6_family = AF_INET6, .sin6_port = htons(80) };
    const int ipv4 = family == AF_INET;
    if (inet_pton(family, ip, ipv4 ? (void *)&v4.sin_addr : (void *)&v6.sin6_addr) != 1)
        return 0;
    const int fd = socket(family, SOCK_STREAM | SOCK_NONBLOCK, 0);
    if (fd == -1) return errno == EAFNOSUPPORT || errno == EPROTONOSUPPORT;
    const int result = connect(fd, ipv4 ? (struct sockaddr *)&v4 : (struct sockaddr *)&v6,
                               ipv4 ? sizeof v4 : sizeof v6);
    const int error = errno;
    close(fd);
    return result == -1 && (error == ENETUNREACH || error == EADDRNOTAVAIL ||
                            error == EAFNOSUPPORT);
}

int main(int argc, char **argv) {
    struct statvfs tmp;
    if (argc < 3 || getenv("LUP_PROBE_HOST_KEY") || geteuid() != 65534 ||
        access("/var/run/docker.sock", F_OK) == 0 ||
        access("/tmp/previous-job", F_OK) == 0 ||
        statvfs("/tmp", &tmp) || tmp.f_blocks * tmp.f_frsize != 8 * 1024 * 1024 ||
        !blocked(AF_INET, "192.0.2.1") || !blocked(AF_INET6, "2001:db8::1"))
        return 1;
    for (int i = 2; i < argc; i++) {
        FILE *file = fopen(argv[i], "r");
        if (file) {
            fclose(file);
            return 2;
        }
    }

    if (!strcmp(argv[1], "boundary")) {
        FILE *marker = fopen("/tmp/previous-job", "w");
        if (!marker || fputs("job-local\n", marker) < 0 || fclose(marker)) return 3;
        puts("boundary-ok");
    } else if (!strcmp(argv[1], "memory")) {
        puts("memory-ready");
        fflush(stdout);
        const size_t size = 192 * 1024 * 1024;
        volatile char *memory = malloc(size);
        if (!memory) return 4;
        for (size_t i = 0; i < size; i += 4096) memory[i] = 1;
        return 5;
    } else if (!strcmp(argv[1], "timeout")) {
        pid_t child = fork();
        if (child < 0) return 6;
        if (child > 0) {
            puts("timeout-ready");
            fflush(stdout);
        }
        sleep(12);
    } else if (!strcmp(argv[1], "output")) {
        puts("output-ready");
        fflush(stdout);
        for (int i = 0; i < 4096; i++) {
            fputs("synthetic stdout padding\n", stdout);
            fputs("synthetic stderr padding\n", stderr);
        }
    } else return 7;
    return 0;
}
