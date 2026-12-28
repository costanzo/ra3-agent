//! Dispatch against the active session. The order keeps its permit while the
//! game acknowledges it, so the sampler can continue to detect match changes.
use super::sound::NativeSound;
use crate::{
    commands::{CameraRequest, Input, InputRequest, Reason, Request, validation},
    state::GameState,
};
use ra3_agent_game::{AbilityTarget, GameInspection, LocalMatch, UnitOrder};
use std::sync::Arc;
use tokio::task::spawn_blocking;
use uuid::Uuid;

pub(super) fn dispatch(
    state: Arc<GameState>,
    inspection: Option<&GameInspection>,
    current: Option<&LocalMatch>,
    sound: &mut NativeSound,
    request: Request,
) {
    let active = |match_id: Uuid| {
        let (game, player) = inspection
            .zip(current)
            .filter(|_| state.match_id() == Some(match_id))
            .ok_or(Reason::MatchChanged)?;
        if game.window_unresponsive() {
            state.invalidate_snapshot();
            return Err(Reason::SnapshotUnavailable);
        }
        Ok((game.clone(), player.clone()))
    };
    match request {
        Request::Sound { settings, reply } => {
            if !reply.is_closed() {
                let _ = reply.send(sound.set(&state, inspection, settings));
            }
        }
        Request::Camera(CameraRequest {
            focus,
            reply,
            permit,
        }) => {
            if reply.is_closed() {
                return;
            }
            let context = active(focus.match_id);
            spawn_blocking(move || {
                let _permit = permit;
                let validate = || validation::validate_camera(&state, focus);
                let result = context.and_then(|(game, current)| {
                    validate()?;
                    let active = || !reply.is_closed() && validate().is_ok();
                    game.focus_camera(&current, focus.target.x, focus.target.y, active)?;
                    validate()
                });
                let _ = reply.send(result);
            });
        }
        Request::Input(InputRequest {
            control,
            input,
            reply,
            permit,
        }) => {
            if reply.is_closed() {
                return;
            }
            let match_id = control.match_id;
            let context = active(match_id);
            spawn_blocking(move || {
                let _permit = permit;
                let result = context.and_then(|(game, current)| {
                    state.check_control(control)?;
                    let active = || !reply.is_closed() && state.check_control(control).is_ok();
                    match input {
                        Input::SelectProtocol { protocol_id } => {
                            validation::validate_protocol(&state, match_id, protocol_id)?;
                            game.select_protocol(&current, protocol_id, active)?;
                        }
                        Input::Unload { unit_id } => {
                            let container =
                                validation::unload_container(&state, match_id, unit_id)?;
                            let unload = UnitOrder::UseAbility {
                                id: "unload".into(),
                                target: AbilityTarget::None,
                            };
                            game.order_unit(&current, container, unload, active)?;
                        }
                        Input::Unit { unit_id, mut order } => {
                            validation::validate_unit(&state, match_id, unit_id, &mut order)?;
                            game.order_unit(&current, unit_id, order, active)?;
                        }
                        Input::Production {
                            building_id,
                            action,
                        } => {
                            let (id, order) = validation::prepare_production(
                                &state,
                                match_id,
                                &building_id,
                                action,
                            )?;
                            game.order_production(&current, id, order, active)?;
                        }
                    }
                    Ok(())
                });
                let _ = reply.send(result);
            });
        }
    }
}
