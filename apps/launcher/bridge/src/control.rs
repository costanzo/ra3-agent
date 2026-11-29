use ra3_agent_game::Click;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::sound;

#[cfg(windows)]
use std::sync::Arc;
#[cfg(windows)]
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ClientPoint {
    x: u16,
    y: u16,
}

impl ClientPoint {
    fn left(self) -> Click {
        Click::Left(self.x, self.y)
    }

    fn right(self) -> Click {
        Click::Right(self.x, self.y)
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Command {
    Client(ClientCommand),
    Screen(ScreenCommand),
}

impl Command {
    pub fn clicks(self) -> (Uuid, Vec<Click>) {
        match self {
            Self::Client(command) => command.clicks(),
            Self::Screen(ScreenCommand {
                match_id,
                screen_move,
            }) => (
                match_id,
                vec![
                    Click::ScreenLeft(screen_move.unit.x, screen_move.unit.y),
                    Click::ScreenRight(screen_move.target.x, screen_move.target.y),
                ],
            ),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScreenCommand {
    match_id: Uuid,
    screen_move: ScreenMove,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScreenMove {
    unit: ScreenPoint,
    target: ScreenPoint,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScreenPoint {
    x: i32,
    y: i32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClientCommand {
    match_id: Uuid,
    unit: ClientPoint,
    action: UnitAction,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum UnitAction {
    Move {
        target: ClientPoint,
    },
    Attack {
        target: ClientPoint,
    },
    UseAbility {
        button: ClientPoint,
        target: Option<ClientPoint>,
    },
}

impl ClientCommand {
    fn clicks(self) -> (Uuid, Vec<Click>) {
        let mut clicks = vec![self.unit.left()];
        match self.action {
            UnitAction::Move { target } | UnitAction::Attack { target } => {
                clicks.push(target.right());
            }
            UnitAction::UseAbility { button, target } => {
                clicks.push(button.left());
                clicks.extend(target.map(ClientPoint::left));
            }
        }
        (self.match_id, clicks)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Build {
    match_id: Uuid,
    producer: ClientPoint,
    action: ProductionAction,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum ProductionAction {
    Train {
        button: ClientPoint,
    },
    QueueStructure {
        button: ClientPoint,
    },
    ResearchUpgrade {
        button: ClientPoint,
    },
    PlaceStructure {
        button: ClientPoint,
        target: ClientPoint,
    },
}

impl Build {
    pub fn clicks(self) -> (Uuid, Vec<Click>) {
        let mut clicks = vec![self.producer.left()];
        match self.action {
            ProductionAction::Train { button }
            | ProductionAction::QueueStructure { button }
            | ProductionAction::ResearchUpgrade { button } => clicks.push(button.left()),
            ProductionAction::PlaceStructure { button, target } => {
                clicks.extend([button.left(), target.left()]);
            }
        }
        (self.match_id, clicks)
    }
}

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
}

#[cfg(windows)]
pub enum Request {
    Clicks(ClickRequest),
    Sound {
        settings: sound::Settings,
        reply: oneshot::Sender<Result<sound::Status, sound::Error>>,
    },
}

#[cfg(windows)]
pub struct ClickRequest {
    pub match_id: Uuid,
    pub clicks: Vec<Click>,
    pub reply: oneshot::Sender<Result<(), Failure>>,
    pub _permit: OwnedSemaphorePermit,
}

impl Controls {
    #[cfg(windows)]
    pub fn native() -> (Self, mpsc::Receiver<Request>) {
        let (sender, receiver) = mpsc::channel(1);
        let controls = Self {
            native: Some(NativeControls {
                sender,
                available: Arc::new(Semaphore::new(1)),
            }),
        };
        (controls, receiver)
    }

    pub async fn execute(&self, match_id: Uuid, clicks: Vec<Click>) -> Result<(), Failure> {
        #[cfg(windows)]
        if let Some(native) = &self.native {
            let permit = Arc::clone(&native.available)
                .try_acquire_owned()
                .map_err(|_| Failure::new(Reason::InputBusy))?;
            let (reply, result) = oneshot::channel();
            native
                .sender
                .try_send(Request::Clicks(ClickRequest {
                    match_id,
                    clicks,
                    reply,
                    _permit: permit,
                }))
                .map_err(|_| Failure::new(Reason::InputUnavailable))?;
            return result
                .await
                .unwrap_or_else(|_| Err(Failure::new(Reason::InputUnavailable)));
        }
        #[cfg(not(windows))]
        let _ = (match_id, clicks);
        Err(Failure::new(Reason::UnsupportedSource))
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub reason: Reason,
    pub clicks_sent: usize,
}

impl Failure {
    pub fn new(reason: Reason) -> Self {
        Self {
            reason,
            clicks_sent: 0,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    InvalidRequest,
    InvalidHost,
    UnsupportedSource,
    #[cfg(windows)]
    MatchChanged,
    #[cfg(windows)]
    GameNotForeground,
    #[cfg(windows)]
    InvalidPoint,
    #[cfg(windows)]
    InputBusy,
    #[cfg(windows)]
    InputUnavailable,
    #[cfg(windows)]
    InputFailed,
}

#[cfg(windows)]
impl From<ra3_agent_game::InputFailure> for Failure {
    fn from(error: ra3_agent_game::InputFailure) -> Self {
        use ra3_agent_game::InputError;
        let reason = match error.reason {
            InputError::MatchChanged => Reason::MatchChanged,
            InputError::GameNotForeground => Reason::GameNotForeground,
            InputError::InvalidPoint => Reason::InvalidPoint,
            InputError::InputBusy => Reason::InputBusy,
            InputError::InputFailed => Reason::InputFailed,
        };
        Self {
            reason,
            clicks_sent: error.clicks_sent,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attacks_with_a_right_click_after_selecting_the_unit() {
        let request = Command::Client(ClientCommand {
            match_id: Uuid::nil(),
            unit: ClientPoint { x: 10, y: 20 },
            action: UnitAction::Attack {
                target: ClientPoint { x: 30, y: 40 },
            },
        });
        assert_eq!(
            request.clicks().1,
            [Click::Left(10, 20), Click::Right(30, 40)]
        );
    }

    #[test]
    fn moves_using_physical_screen_points_on_a_secondary_monitor() {
        let match_id = Uuid::nil();
        let payload = br#"{
            "matchId": "00000000-0000-0000-0000-000000000000",
            "screenMove": {
                "unit": { "x": -800, "y": 240 },
                "target": { "x": -600, "y": 340 }
            }
        }"#;
        let axum::Json(request) = axum::Json::<Command>::from_bytes(payload).unwrap();
        assert_eq!(
            request.clicks(),
            (
                match_id,
                vec![Click::ScreenLeft(-800, 240), Click::ScreenRight(-600, 340)]
            )
        );
    }

    #[test]
    fn clicks_the_producer_and_the_build_button_before_placement() {
        let request = Build {
            match_id: Uuid::nil(),
            producer: ClientPoint { x: 10, y: 20 },
            action: ProductionAction::PlaceStructure {
                button: ClientPoint { x: 90, y: 10 },
                target: ClientPoint { x: 30, y: 40 },
            },
        };
        assert_eq!(
            request.clicks().1,
            [
                Click::Left(10, 20),
                Click::Left(90, 10),
                Click::Left(30, 40)
            ]
        );
    }
}
