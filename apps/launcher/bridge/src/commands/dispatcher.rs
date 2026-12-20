use super::{Failure, Input, Reason};
use crate::api::{control::CameraFocus, sound};
#[cfg(windows)]
use std::sync::Arc;
#[cfg(windows)]
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot};
use uuid::Uuid;

#[derive(Clone, Default)]
pub struct Controls {
    #[cfg(windows)]
    native: Option<NativeControls>,
}

#[cfg(windows)]
#[derive(Clone)]
struct NativeControls {
    sender: mpsc::Sender<Request>,
    available: Arc<Semaphore>,
    camera_available: Arc<Semaphore>,
}

#[cfg(windows)]
pub enum Request {
    Input(InputRequest),
    Camera(CameraRequest),
    Sound {
        settings: sound::Settings,
        reply: oneshot::Sender<Result<sound::Status, sound::Error>>,
    },
}

#[cfg(windows)]
pub struct CameraRequest {
    pub focus: CameraFocus,
    pub reply: oneshot::Sender<Result<(), Reason>>,
    pub permit: OwnedSemaphorePermit,
}

#[cfg(windows)]
pub struct InputRequest {
    pub match_id: Uuid,
    pub input: Input,
    pub reply: oneshot::Sender<Result<(), Failure>>,
    pub _permit: OwnedSemaphorePermit,
}

impl Controls {
    #[cfg(windows)]
    pub fn native() -> (Self, mpsc::Receiver<Request>) {
        // A pending camera jump must not consume the slot for a unit order.
        let (sender, receiver) = mpsc::channel(2);
        let controls = Self {
            native: Some(NativeControls {
                sender,
                available: Arc::new(Semaphore::new(1)),
                camera_available: Arc::new(Semaphore::new(1)),
            }),
        };
        (controls, receiver)
    }

    pub async fn execute(&self, match_id: Uuid, input: Input) -> Result<(), Failure> {
        #[cfg(windows)]
        if let Some(native) = &self.native {
            let permit = Arc::clone(&native.available)
                .try_acquire_owned()
                .map_err(|_| Failure::new(Reason::InputBusy))?;
            let (reply, result) = oneshot::channel();
            native
                .sender
                .try_send(Request::Input(InputRequest {
                    match_id,
                    input,
                    reply,
                    _permit: permit,
                }))
                .map_err(|_| Failure::new(Reason::InputUnavailable))?;
            return result
                .await
                .unwrap_or_else(|_| Err(Failure::new(Reason::InputUnavailable)));
        }
        #[cfg(not(windows))]
        let _ = (match_id, input);
        Err(Failure::new(Reason::UnsupportedSource))
    }

    pub async fn focus_camera(&self, focus: CameraFocus) -> Result<(), Reason> {
        #[cfg(windows)]
        if let Some(native) = &self.native {
            let permit = Arc::clone(&native.camera_available)
                .try_acquire_owned()
                .map_err(|_| Reason::InputBusy)?;
            let (reply, result) = oneshot::channel();
            native
                .sender
                .try_send(Request::Camera(CameraRequest {
                    focus,
                    reply,
                    permit,
                }))
                .map_err(|error| match error {
                    mpsc::error::TrySendError::Full(_) => Reason::InputBusy,
                    mpsc::error::TrySendError::Closed(_) => Reason::CommandUnavailable,
                })?;
            return result.await.unwrap_or(Err(Reason::CommandUnavailable));
        }
        #[cfg(not(windows))]
        let _ = focus;
        Err(Reason::UnsupportedSource)
    }

    pub async fn set_sound(
        &self,
        settings: sound::Settings,
    ) -> Result<sound::Status, sound::Error> {
        #[cfg(windows)]
        if let Some(native) = &self.native {
            let (reply, response) = oneshot::channel();
            native
                .sender
                .try_send(Request::Sound { settings, reply })
                .map_err(|error| match error {
                    mpsc::error::TrySendError::Full(_) => sound::Error::Busy,
                    mpsc::error::TrySendError::Closed(_) => sound::Error::Unavailable,
                })?;
            return response.await.unwrap_or(Err(sound::Error::Unavailable));
        }
        let _ = settings;
        Err(sound::Error::Unavailable)
    }
}
