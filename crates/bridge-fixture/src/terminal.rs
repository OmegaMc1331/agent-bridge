use std::io;

#[cfg(unix)]
mod platform {
    use std::io;
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicBool, Ordering};

    static HANDLER: OnceLock<fn()> = OnceLock::new();
    static RESIZED: AtomicBool = AtomicBool::new(false);

    pub fn enable_vt_output() {}

    pub struct RawMode {
        original: libc::termios,
    }

    impl RawMode {
        pub fn enable() -> io::Result<Self> {
            let mut original: libc::termios = unsafe { std::mem::zeroed() };
            if unsafe { libc::tcgetattr(0, &raw mut original) } != 0 {
                return Err(io::Error::last_os_error());
            }
            let mut raw = original;
            unsafe { libc::cfmakeraw(&raw mut raw) };
            raw.c_oflag |= libc::OPOST | libc::ONLCR;
            if unsafe { libc::tcsetattr(0, libc::TCSANOW, &raw const raw) } != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Self { original })
        }
    }

    impl Drop for RawMode {
        fn drop(&mut self) {
            unsafe { libc::tcsetattr(0, libc::TCSANOW, &raw const self.original) };
        }
    }

    pub fn size() -> io::Result<(u16, u16)> {
        let mut size: libc::winsize = unsafe { std::mem::zeroed() };
        if unsafe { libc::ioctl(1, libc::TIOCGWINSZ, &raw mut size) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((size.ws_col, size.ws_row))
    }

    extern "C" fn on_signal(_: libc::c_int) {
        if let Some(handler) = HANDLER.get() {
            handler();
        }
    }

    pub fn on_interrupt(handler: fn()) -> io::Result<()> {
        let _ = HANDLER.set(handler);
        let action = on_signal as extern "C" fn(libc::c_int) as libc::sighandler_t;
        if unsafe { libc::signal(libc::SIGINT, action) } == libc::SIG_ERR {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    extern "C" fn on_resize(_: libc::c_int) {
        RESIZED.store(true, Ordering::Relaxed);
    }

    pub fn watch_resizes() -> io::Result<()> {
        let action = on_resize as extern "C" fn(libc::c_int) as libc::sighandler_t;
        if unsafe { libc::signal(libc::SIGWINCH, action) } == libc::SIG_ERR {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub fn take_resized() -> bool {
        RESIZED.swap(false, Ordering::Relaxed)
    }

    pub fn ignore_hangup() -> io::Result<()> {
        for signal in [libc::SIGHUP, libc::SIGTERM] {
            if unsafe { libc::signal(signal, libc::SIG_IGN) } == libc::SIG_ERR {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(())
    }
}

#[cfg(windows)]
mod platform {
    use std::io;
    use std::sync::OnceLock;

    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::Console::{
        CONSOLE_MODE, CONSOLE_SCREEN_BUFFER_INFO, CTRL_C_EVENT, ENABLE_PROCESSED_OUTPUT,
        ENABLE_VIRTUAL_TERMINAL_INPUT, ENABLE_VIRTUAL_TERMINAL_PROCESSING, GetConsoleMode,
        GetConsoleScreenBufferInfo, GetStdHandle, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
        SetConsoleCtrlHandler, SetConsoleMode,
    };

    static HANDLER: OnceLock<fn()> = OnceLock::new();

    fn handle(which: u32) -> HANDLE {
        unsafe { GetStdHandle(which) }
    }

    pub fn enable_vt_output() {
        let output = handle(STD_OUTPUT_HANDLE);
        let mut mode: CONSOLE_MODE = 0;
        if unsafe { GetConsoleMode(output, &raw mut mode) } != 0 {
            unsafe {
                SetConsoleMode(
                    output,
                    mode | ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING,
                )
            };
        }
    }

    pub struct RawMode {
        original: CONSOLE_MODE,
    }

    impl RawMode {
        pub fn enable() -> io::Result<Self> {
            let input = handle(STD_INPUT_HANDLE);
            let mut original: CONSOLE_MODE = 0;
            if unsafe { GetConsoleMode(input, &raw mut original) } == 0 {
                return Err(io::Error::last_os_error());
            }
            if unsafe { SetConsoleMode(input, ENABLE_VIRTUAL_TERMINAL_INPUT) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Self { original })
        }
    }

    impl Drop for RawMode {
        fn drop(&mut self) {
            unsafe { SetConsoleMode(handle(STD_INPUT_HANDLE), self.original) };
        }
    }

    pub fn size() -> io::Result<(u16, u16)> {
        let mut info: CONSOLE_SCREEN_BUFFER_INFO = unsafe { std::mem::zeroed() };
        if unsafe { GetConsoleScreenBufferInfo(handle(STD_OUTPUT_HANDLE), &raw mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let window = info.srWindow;
        let cols = u16::try_from(window.Right - window.Left + 1).unwrap_or(0);
        let rows = u16::try_from(window.Bottom - window.Top + 1).unwrap_or(0);
        Ok((cols, rows))
    }

    unsafe extern "system" fn on_control(event: u32) -> windows_sys::core::BOOL {
        if event == CTRL_C_EVENT {
            if let Some(handler) = HANDLER.get() {
                handler();
            }
            return 1;
        }
        0
    }

    unsafe extern "system" fn ignore_control(_event: u32) -> windows_sys::core::BOOL {
        std::thread::sleep(std::time::Duration::from_secs(600));
        1
    }

    pub fn on_interrupt(handler: fn()) -> io::Result<()> {
        let _ = HANDLER.set(handler);
        if unsafe { SetConsoleCtrlHandler(Some(on_control), 1) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Windows has no resize signal; the size is polled.
    pub fn watch_resizes() -> io::Result<()> {
        Ok(())
    }

    pub fn take_resized() -> bool {
        false
    }

    pub fn ignore_hangup() -> io::Result<()> {
        if unsafe { SetConsoleCtrlHandler(Some(ignore_control), 1) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

pub use platform::{
    RawMode, enable_vt_output, ignore_hangup, on_interrupt, take_resized, watch_resizes,
};

pub fn size() -> io::Result<(u16, u16)> {
    platform::size()
}
