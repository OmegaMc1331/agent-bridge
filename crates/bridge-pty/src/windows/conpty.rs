use std::io;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::sync::{Mutex, PoisonError};

use windows_sys::Win32::System::Console::{
    COORD, ClosePseudoConsole, CreatePseudoConsole, HPCON, ResizePseudoConsole,
};

use crate::PtySize;

pub(super) struct PseudoConsole {
    handle: Mutex<Option<HPCON>>,
}

impl PseudoConsole {
    pub(super) fn create(
        size: PtySize,
        input: &OwnedHandle,
        output: &OwnedHandle,
    ) -> io::Result<Self> {
        let mut handle: HPCON = 0;
        let result = unsafe {
            CreatePseudoConsole(
                coord(size)?,
                input.as_raw_handle(),
                output.as_raw_handle(),
                0,
                &raw mut handle,
            )
        };
        if result < 0 {
            return Err(io::Error::from_raw_os_error(result));
        }
        Ok(Self {
            handle: Mutex::new(Some(handle)),
        })
    }

    pub(super) fn raw(&self) -> Option<HPCON> {
        *self.handle.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) fn resize(&self, size: PtySize) -> io::Result<()> {
        let guard = self.handle.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(handle) = *guard else {
            return Ok(());
        };
        let result = unsafe { ResizePseudoConsole(handle, coord(size)?) };
        if result < 0 {
            return Err(io::Error::from_raw_os_error(result));
        }
        Ok(())
    }

    pub(super) fn close(&self) {
        let handle = self
            .handle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(handle) = handle {
            unsafe { ClosePseudoConsole(handle) };
        }
    }
}

impl Drop for PseudoConsole {
    fn drop(&mut self) {
        self.close();
    }
}

fn coord(size: PtySize) -> io::Result<COORD> {
    let size = PtySize::clamped(size.cols, size.rows);
    Ok(COORD {
        X: i16::try_from(size.cols).map_err(io::Error::other)?,
        Y: i16::try_from(size.rows).map_err(io::Error::other)?,
    })
}
