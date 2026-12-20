use super::{Controls, Failure, Input, errors};
use crate::{
    api::{
        control::CameraFocus,
        hud,
        orders::{Error, Receipt},
        production, sound, unit_command,
    },
    demo::DemoBackend,
    state::GameState,
};
use std::sync::Arc;
use uuid::Uuid;

#[derive(Clone)]
pub(crate) struct CommandService {
    state: Arc<GameState>,
    controls: Controls,
    demo: Option<Arc<DemoBackend>>,
}

impl CommandService {
    pub(crate) fn new(
        state: Arc<GameState>,
        controls: Controls,
        demo: Option<Arc<DemoBackend>>,
    ) -> Self {
        Self {
            state,
            controls,
            demo,
        }
    }

    pub(crate) async fn execute(&self, match_id: Uuid, input: Input) -> Result<(), Failure> {
        self.controls.execute(match_id, input).await
    }

    pub(crate) async fn focus_camera(&self, focus: CameraFocus) -> Result<CameraFocus, Error> {
        self.controls
            .focus_camera(focus)
            .await
            .map_err(errors::command_error)?;
        Ok(focus)
    }

    pub(crate) async fn set_sound(
        &self,
        settings: sound::Settings,
    ) -> Result<sound::Status, sound::Error> {
        match &self.demo {
            Some(demo) => demo.set_sound(settings),
            None => self.controls.set_sound(settings).await,
        }
    }

    pub(crate) fn order_unit(&self, order: unit_command::Order) -> Result<Receipt, Error> {
        self.demo
            .as_ref()
            .ok_or(Error::UnsupportedSource)?
            .order_unit(order)
    }

    pub(crate) async fn order_production(
        &self,
        order: production::Order,
    ) -> Result<Receipt, Error> {
        if let Some(demo) = &self.demo {
            return demo.order_production(order);
        }
        self.controls
            .execute(
                order.match_id,
                Input::Production {
                    building_id: order.building_id,
                    action: order.action,
                },
            )
            .await
            .map_err(|failure| errors::command_error(failure.reason))?;
        Ok(Receipt {
            sequence: self.state.next_sequence(order.match_id)?,
        })
    }

    pub(crate) async fn order_hud(&self, order: hud::Order) -> Result<Receipt, Error> {
        if let Some(demo) = &self.demo {
            return demo.order_hud(order);
        }
        self.controls
            .execute(order.match_id, Input::Hud(order.action))
            .await
            .map_err(|failure| errors::command_error(failure.reason))?;
        Ok(Receipt {
            sequence: self.state.next_sequence(order.match_id)?,
        })
    }
}
