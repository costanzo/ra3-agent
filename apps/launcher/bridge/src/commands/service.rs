#[cfg(any(windows, test))]
use super::Controls;
use super::{Input, Reason};
#[cfg(any(windows, test))]
use crate::state::GameState;
use crate::state::control::Control;
use crate::{
    api::{control::CameraFocus, hud, orders::Receipt, production, sound, unit_command},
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

    pub(crate) async fn execute(&self, control: Control, input: Input) -> Result<(), Reason> {
        match (self, control, input) {
            #[cfg(any(windows, test))]
            (Self::Native { controls, state }, control, input) => {
                // Game reports an inactive pre-submit guard as MatchChanged. Only
                // clarify that case, preserving any uncertain delivery after submission.
                let result = controls.execute(control, input).await;
                if result == Err(Reason::MatchChanged)
                    && state.check_control(control) == Err(Reason::ControlLost)
                {
                    return Err(Reason::ControlLost);
                }
                result
            }
            _ => Err(Reason::UnsupportedSource),
        }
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

    pub(crate) fn order_unit(&self, order: unit_command::Order) -> Result<Receipt, Reason> {
        match self {
            Self::Demo(demo) => demo.order_unit(order),
            _ => Err(Reason::UnsupportedSource),
        }
    }

    pub(crate) async fn order_production(
        &self,
        control: Control,
        order: production::Order,
    ) -> Result<Receipt, Reason> {
        if let Self::Demo(demo) = self {
            return demo.order_production(order);
        }
        self.native_order(
            control,
            Input::Production {
                building_id: order.building_id,
                action: order.action,
            },
        )
        .await
    }

    pub(crate) async fn order_hud(
        &self,
        control: Control,
        order: hud::Order,
    ) -> Result<Receipt, Reason> {
        if let Self::Demo(demo) = self {
            return demo.order_hud(order);
        }
        self.native_order(control, Input::Hud(order.action)).await
    }

    async fn native_order(&self, control: Control, input: Input) -> Result<Receipt, Reason> {
        match (self, control, input) {
            #[cfg(any(windows, test))]
            (Self::Native { state, .. }, control, input) => {
                self.execute(control, input).await.map_err(order_reason)?;
                Ok(Receipt {
                    sequence: state.next_sequence(control.match_id)?,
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
