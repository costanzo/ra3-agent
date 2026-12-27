import { canActivateProtocol, canSelectProtocol, type ProtocolView } from '../../../sdk/src/protocols';
import type { ProtocolIntent, WorldView } from './contracts';

export function protocolAllowed(
  input: ProtocolView & Pick<WorldView, 'source'>,
  type: ProtocolIntent['action']['type'],
  id: number,
) {
  return type === 'activate_protocol'
    ? canActivateProtocol(input, id)
    : type === 'select_protocol' && canSelectProtocol(input, id);
}
