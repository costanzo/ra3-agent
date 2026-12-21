use super::{Input, Reason};
use crate::api::{control::CameraFocus, sound};
use crate::state::control::Control;
use std::sync::Arc;
use tokio::sync::{
    OwnedSemaphorePermit, Semaphore,
    mpsc::{self, error::TrySendError},
    oneshot,
};

#[derive(Clone)]
pub struct Controls {
    sender: mpsc::Sender<Request>,
    available: Arc<Semaphore>,
    camera_available: Arc<Semaphore>,
}

pub enum Request {
    Input(InputRequest),
    Camera(CameraRequest),
    Sound {
        settings: sound::Settings,
        reply: oneshot::Sender<Result<sound::Status, Reason>>,
    },
}

pub struct CameraRequest {
    pub focus: CameraFocus,
    pub reply: oneshot::Sender<Result<(), Reason>>,
    pub permit: OwnedSemaphorePermit,
}

pub struct InputRequest {
    pub control: Control,
    pub input: Input,
    pub reply: oneshot::Sender<Result<(), Reason>>,
    pub permit: OwnedSemaphorePermit,
}

impl Controls {
    pub fn native() -> (Self, mpsc::Receiver<Request>) {
        // A pending camera jump must not consume the slot for a unit order.
        let (sender, receiver) = mpsc::channel(2);
        let controls = Self {
            sender,
            available: Arc::new(Semaphore::new(1)),
            camera_available: Arc::new(Semaphore::new(1)),
        };
        (controls, receiver)
    }

    pub async fn execute(&self, control: Control, input: Input) -> Result<(), Reason> {
        let permit = Arc::clone(&self.available)
            .try_acquire_owned()
            .map_err(|_| Reason::InputBusy)?;
        self.dispatch(Reason::InputBusy, Reason::InputUnavailable, |reply| {
            Request::Input(InputRequest {
                control,
                input,
                reply,
                permit,
            })
        })
        .await
    }

    pub async fn focus_camera(&self, focus: CameraFocus) -> Result<(), Reason> {
        let permit = Arc::clone(&self.camera_available)
            .try_acquire_owned()
            .map_err(|_| Reason::InputBusy)?;
        self.dispatch(Reason::InputBusy, Reason::CommandUnavailable, |reply| {
            Request::Camera(CameraRequest {
                focus,
                reply,
                permit,
            })
        })
        .await
    }

    pub async fn set_sound(&self, settings: sound::Settings) -> Result<sound::Status, Reason> {
        self.dispatch(Reason::SoundBusy, Reason::SoundUnavailable, |reply| {
            Request::Sound { settings, reply }
        })
        .await
    }

    async fn dispatch<T>(
        &self,
        busy: Reason,
        unavailable: Reason,
        request: impl FnOnce(oneshot::Sender<Result<T, Reason>>) -> Request,
    ) -> Result<T, Reason> {
        let (reply, result) = oneshot::channel();
        self.sender
            .try_send(request(reply))
            .map_err(|error| match error {
                TrySendError::Full(_) => busy,
                TrySendError::Closed(_) => unavailable,
            })?;
        result.await.unwrap_or(Err(unavailable))
    }
}
