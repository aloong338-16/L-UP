"""Developer-only Windows Job Object check; executes only the synthetic WASM probe."""

import ctypes as c
from ctypes import wintypes as w
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


class BasicLimits(c.Structure):
    _fields_ = [
        ("process_time", c.c_int64), ("job_time", c.c_int64), ("flags", w.DWORD),
        ("min_working_set", c.c_size_t), ("max_working_set", c.c_size_t),
        ("active_limit", w.DWORD), ("affinity", c.c_size_t),
        ("priority", w.DWORD), ("scheduling", w.DWORD),
    ]


class ExtendedLimits(c.Structure):
    _fields_ = [
        ("basic", BasicLimits), ("io_counters", c.c_uint64 * 6),
        ("process_memory", c.c_size_t), ("job_memory", c.c_size_t),
        ("peak_process_memory", c.c_size_t), ("peak_job_memory", c.c_size_t),
    ]


class Accounting(c.Structure):
    _fields_ = [
        ("times", c.c_int64 * 4), ("page_faults", w.DWORD),
        ("total_processes", w.DWORD), ("active_processes", w.DWORD),
        ("terminated_processes", w.DWORD),
    ]


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def run_trial(node, trial):
    kernel = c.WinDLL("kernel32", use_last_error=True)

    def api(name, result, *args):
        method = getattr(kernel, name)
        method.argtypes = args
        method.restype = result
        return method

    def win(value):
        if not value:
            raise c.WinError(c.get_last_error())
        return value

    create_job = api("CreateJobObjectW", w.HANDLE, c.c_void_p, w.LPCWSTR)
    get_current = api("GetCurrentProcess", w.HANDLE)
    assign = api("AssignProcessToJobObject", w.BOOL, w.HANDLE, w.HANDLE)
    is_in_job = api("IsProcessInJob", w.BOOL, w.HANDLE, w.HANDLE, c.POINTER(w.BOOL))
    set_info = api("SetInformationJobObject", w.BOOL, w.HANDLE, w.INT, c.c_void_p, w.DWORD)
    query_info = api("QueryInformationJobObject", w.BOOL, w.HANDLE, w.INT, c.c_void_p,
                     w.DWORD, c.POINTER(w.DWORD))
    allocate = api("VirtualAlloc", c.c_void_p, c.c_void_p, c.c_size_t, w.DWORD, w.DWORD)
    release = api("VirtualFree", w.BOOL, c.c_void_p, c.c_size_t, w.DWORD)
    open_process = api("OpenProcess", w.HANDLE, w.DWORD, w.BOOL, w.DWORD)
    close_handle = api("CloseHandle", w.BOOL, w.HANDLE)

    mib = 1024 * 1024
    memory_limit = 768 * mib
    process_limit = 3  # This launcher, the Node dispatcher, and one WASM worker.
    flags = 0x8 | 0x200 | 0x2000  # Active processes, job commit, kill on close.
    extended_class, accounting_class = 9, 1
    request = memory_limit + mib

    if trial == "limits":
        # Compare with the same native commit before joining the job; no pages are touched.
        memory = win(allocate(None, request, 0x3000, 4))
        win(release(memory, 0, 0x8000))

    job = win(create_job(None, None))
    limits = ExtendedLimits()
    limits.basic.flags = flags
    limits.basic.active_limit = process_limit
    limits.job_memory = memory_limit
    win(set_info(job, extended_class, c.byref(limits), c.sizeof(limits)))
    # Keep this non-inheritable handle until the launcher exits; no child can keep the job alive.
    win(assign(job, get_current()))

    def query(info, layout):
        result = layout()
        win(query_info(job, info, c.byref(result), c.sizeof(result), None))
        return result

    def member(handle):
        result = w.BOOL()
        win(is_in_job(handle, job, c.byref(result)))
        require(result.value, "Expected process in the configured Windows job.")

    member(get_current())
    actual = query(extended_class, ExtendedLimits)
    require((actual.basic.flags, actual.basic.active_limit, actual.job_memory)
            == (flags, process_limit, memory_limit), "Windows did not apply the requested limits.")

    child_env = {name: os.environ[name] for name in ("SystemRoot", "SystemDrive", "TEMP", "TMP")
                 if name in os.environ}
    common = {"env": child_env, "cwd": tempfile.gettempdir(), "stdin": subprocess.DEVNULL}
    if trial == "workload":
        probe = Path(__file__).with_name("wasm-runner-probe.mjs").resolve()
        subprocess.run([node, str(probe)], check=True, timeout=150, creationflags=subprocess.CREATE_NO_WINDOW,
                       **common)
        actual = query(extended_class, ExtendedLimits)
        require(query(accounting_class, Accounting).active_processes == 1, "A probe process was left behind.")
        require(0 < actual.peak_job_memory <= memory_limit,
                f"Unexpected job peak: {actual.peak_job_memory} bytes (limit {memory_limit}).")
        peak = (actual.peak_job_memory + mib - 1) // mib
        print(f"PASS: Windows job reclaimed all workers; peak commit {peak} / 768 MiB")
        return

    small = win(allocate(None, mib, 0x3000, 4))
    win(release(small, 0, 0x8000))
    excess = allocate(None, request, 0x3000, 4)
    error_code = c.get_last_error()
    if excess:
        win(release(excess, 0, 0x8000))
        raise RuntimeError("Windows allowed native memory above the job commit limit.")
    require(error_code in (8, 1455, 1816), f"Unexpected allocation error: {error_code}.")

    suspended = {"creationflags": subprocess.CREATE_NO_WINDOW | 0x4, **common}
    children = []
    try:
        for _ in range(process_limit - 1):
            child = subprocess.Popen([node, "--version"], **suspended)
            children.append(child)
            handle = win(open_process(0x1000, False, child.pid))
            try:
                member(handle)
            finally:
                win(close_handle(handle))
        count = query(accounting_class, Accounting).active_processes
        require(count == process_limit,
                f"Expected {process_limit} active job processes, got {count}; child status: "
                f"{[child.poll() for child in children]}.")
        try:
            children.append(subprocess.Popen([node, "--version"], **suspended))
        except OSError as error:
            if error.winerror not in (5, 1816):
                raise
        else:
            raise RuntimeError("Windows allowed a process above the job limit.")
    finally:
        for child in children:
            if child.poll() is None:
                child.kill()
            child.wait(timeout=5)
    print("PASS: Windows job denied excess native commit and an extra process", flush=True)


def main():
    require(os.name == "nt" and c.sizeof(c.c_void_p) == 8, "This probe requires 64-bit Windows.")
    node = shutil.which("node.exe")
    require(node and Path(node).is_absolute(), "Node.js was not found.")
    if len(sys.argv) == 2 and sys.argv[1] in ("limits", "workload"):
        run_trial(node, sys.argv[1])
        return
    require(len(sys.argv) == 1, "Run this probe without arguments.")
    # A denied native commit can still raise the recorded peak. Measure the workload in a fresh job.
    for trial, timeout in (("limits", 20), ("workload", 160)):
        subprocess.run([sys.executable, "-I", str(Path(__file__).resolve()), trial],
                       stdin=subprocess.DEVNULL, check=True, timeout=timeout)


if __name__ == "__main__":
    main()
