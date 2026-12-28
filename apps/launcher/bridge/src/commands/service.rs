#[cfg(any(windows, test))]
use super::Controls;
use super::{Input, Reason};
#[cfg(any(windows, test))]
use crate::state::GameState;
use crate::state::control::Control;
use crate::{
    api::{
        control::CameraFocus,
        orders::{Order, Receipt, Status},
        player, sound,
    },
    demo::DemoBackend,
};
use std::sync::Arc;

#[derive(Clone)]
pub(crate) enum CommandService {
    Demo(Arc<DemoBackend>),
    #[cfg(any(windows, test))]
    Native {
        state: Arc<GameState>,
        controls: Controls,
    },
    #[cfg(not(windows))]
    Unavailable,
}

impl CommandService {
    pub(crate) fn demo(demo: Arc<DemoBackend>) -> Self {
        Self::Demo(demo)
    }

    #[cfg(any(windows, test))]
    pub(crate) fn native(state: Arc<GameState>, controls: Controls) -> Self {
        Self::Native { state, controls }
    }

    #[cfg(not(windows))]
    pub(crate) fn unavailable() -> Self {
        Self::Unavailable
    }

    pub(crate) async fn focus_camera(&self, focus: CameraFocus) -> Result<CameraFocus, Reason> {
        match (self, focus) {
            #[cfg(any(windows, test))]
            (Self::Native { controls, .. }, focus) => {
                controls.focus_camera(focus).await.map_err(order_reason)?;
                Ok(focus)
            }
            _ => Err(Reason::UnsupportedSource),
        }
    }

    pub(crate) async fn set_sound(
        &self,
        settings: sound::Settings,
    ) -> Result<sound::Status, Reason> {
        match self {
            Self::Demo(demo) => demo.set_sound(settings),
            #[cfg(any(windows, test))]
            Self::Native { controls, .. } => controls.set_sound(settings).await,
            #[cfg(not(windows))]
            Self::Unavailable => Err(Reason::SoundUnavailable),
        }
    }

    pub(crate) async fn submit(&self, control: Control, order: Order) -> Result<Receipt, Reason> {
        if let Self::Demo(demo) = self {
            return Ok(Receipt {
                status: Status::Applied,
                sequence: demo.apply(control, order)?,
            });
        }
        let input = match order {
            Order::Unit(order) => order.into_input()?,
            Order::Building(order) => Input::Production {
                building_id: order.building_id,
                action: order.action,
            },
            Order::Player(order) => match order.action {
                player::Action::SelectProtocol { protocol_id } => Input::SelectProtocol {
                    protocol_id: protocol_id.get(),
                },
                player::Action::ActivateProtocol { .. } => {
                    return Err(Reason::UnsupportedSource);
                }
            },
        };
        self.execute(control, input).await
    }

    pub(crate) async fn execute(&self, control: Control, input: Input) -> Result<Receipt, Reason> {
        match (self, control, input) {
            #[cfg(any(windows, test))]
            (Self::Native { controls, state }, control, input) => {
                let unit = matches!(input, Input::Unit { .. });
                // Only clarify a pre-submit abort. Preserve uncertain delivery after submission.
                let result = controls.execute(control, input).await;
                if result == Err(Reason::MatchChanged)
                    && state.check_control(control) == Err(Reason::ControlLost)
                {
                    return Err(Reason::ControlLost);
                }
                result.map_err(|reason| if unit { reason } else { order_reason(reason) })?;
                Ok(Receipt {
                    status: Status::Submitted,
                    // Once submitted, losing the match cannot prove the order was never sent.
                    sequence: state
                        .next_sequence(control.match_id)
                        .map_err(|_| Reason::CommandUnconfirmed)?,
                })
            }
            _ => Err(Reason::UnsupportedSource),
        }
    }
}

#[cfg(any(windows, test))]
fn order_reason(reason: Reason) -> Reason {
    match reason {
        // For production and evacuation the actor is the producer or container.
        Reason::UnitUnavailable => Reason::BuildingUnavailable,
        Reason::InputUnavailable | Reason::UnitContained => Reason::CommandUnavailable,
        Reason::TargetUnavailable => Reason::CommandRejected,
        other => other,
    }
}
