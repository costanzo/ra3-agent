// This 32-bit Steam 1.12 callback runs on the game's simulation thread.
.section .rdata,"dr"
.code32
.globl {start}
.globl {end}
{start}:
    pushfd
    pushal
    .byte 0xbb                     // mov ebx, address of the adjacent command record
    .long 0
    cmp dword ptr [esp + 40], 1    // Simulation step, as opposed to the other update phases.
    jne 9f
    cmp dword ptr [ebx + {state}], {ready}
    jne 9f
    mov esi, ecx                   // GameLogic this pointer.
    mov eax, {ready}
    mov edx, {running}
    lock cmpxchg dword ptr [ebx + {state}], edx
    jne 9f
    call dword ptr [ebx + {clock}]
    sub eax, dword ptr [ebx + {expiry}]
    jns 8f
    cmp esi, dword ptr [ebx + {logic}]
    jne 7f
    cmp dword ptr [esi + {game_mode}], {skirmish}
    jne 7f
    mov eax, dword ptr [esi + {game_frame}]
    cmp eax, dword ptr [ebx + {frame}]
    jb 7f
    mov eax, dword ptr [ebx + {context}]
    mov eax, dword ptr [eax]
    test eax, eax
    jz 7f
    mov edx, dword ptr [ebx + {owner}]
    cmp dword ptr [eax + {local_player}], edx
    jne 7f
    cmp dword ptr [ebx + {action}], {batch_action}
    jne .Lsingle
    // Mode 0 is one shared order. Modes 1 and 2 are sequences.
    mov eax, dword ptr [ebx + {batch_mode}]
    cmp eax, 2
    ja 7f
    cmp eax, {group_mode}
    jne .Lbatch_count
    cmp dword ptr [ebx + {batch_count}], 2
    jb 7f
.Lbatch_count:
    mov eax, dword ptr [ebx + {batch_count}]
    dec eax
    cmp eax, {route_limit}
    jae 7f
    mov dword ptr [ebx + {batch_cursor}], 0
.Lbatch_validate:
    imul ebp, dword ptr [ebx + {batch_cursor}], {step_bytes}
    lea ebp, [ebx + ebp + {route_steps}]
    mov eax, dword ptr [ebp]
    mov dword ptr [ebx + {thing}], eax
    mov eax, dword ptr [ebp + 4]
    mov dword ptr [ebx + {id}], eax
    lea esi, [ebp + 8]
    lea edi, [ebx + {args}]
    mov ecx, 6
    cld
    rep movsd
    mov esi, dword ptr [ebx + {logic}]
    mov edx, dword ptr [ebx + {owner}]
    jmp .Lfind_actor
.Lbatch_checked:
    inc dword ptr [ebx + {batch_cursor}]
    mov eax, dword ptr [ebx + {batch_cursor}]
    cmp eax, dword ptr [ebx + {batch_count}]
    jb .Lbatch_validate
    jmp .Lvalidated
.Lsingle:
    // A protocol purchase belongs to the local player. Reject a raced point
    // expenditure before the normal player stream takes the order.
    cmp dword ptr [ebx + {action}], {select_protocol}
    jne .Lfind_actor
    mov eax, dword ptr [edx + {protocol_store}]
    test eax, eax
    jz 7f
    mov ecx, dword ptr [eax + {protocol_points}]
    test ecx, ecx
    jle 7f
    cmp ecx, dword ptr [ebx + {args} + 4]
    jne 7f
    jmp .Lvalidated
.Lfind_actor:
    mov eax, dword ptr [esi + {thing_list}]
    mov ecx, {max_things}
2:
    test eax, eax
    jz 7f
    cmp eax, dword ptr [ebx + {thing}]
    je 3f
    mov eax, dword ptr [eax + {next}]
    dec ecx
    jnz 2b
    jmp 7f
3:
    mov ecx, dword ptr [ebx + {thing_vtable}]
    cmp dword ptr [eax], ecx
    jne 7f
    mov ecx, dword ptr [ebx + {id}]
    cmp dword ptr [eax + {object_id}], ecx
    jne 7f
    cmp dword ptr [eax + {object_owner}], edx
    jne 7f
    cmp dword ptr [ebx + {action}], {rally}
    je .Lbuilding_control
    cmp dword ptr [ebx + {action}], {sell_action}
    je .Lbuilding_control
    cmp dword ptr [ebx + {action}], {repair_action}
    je .Lbuilding_control
    cmp dword ptr [ebx + {action}], {upgrade_clearance}
    je .Lbuilding_control
    cmp dword ptr [ebx + {action}], {queue_production}
    je .Lproduction
    cmp dword ptr [ebx + {action}], {place_structure}
    je .Lproduction
    test dword ptr [eax + {garrison_word}], {garrison_mask}
    jnz 7f
    mov ecx, dword ptr [eax + {container_id}]
    test ecx, ecx
    jz .Lunit_order
    cmp ecx, -1
    jne 7f
.Lunit_order:
    cmp dword ptr [ebx + {action}], {batch_action}
    jne .Lsingle_unit
    cmp dword ptr [ebx + {batch_mode}], {group_mode}
    jne .Lroute_unit
    // Every member still has to be alive and eligible for the same message.
    mov ecx, dword ptr [eax + {body}]
    test ecx, ecx
    jz 7f
    mov ecx, dword ptr [ecx + 4]
    test ecx, ecx
    jle 7f
    cmp ecx, 0x7f800000
    jae 7f
    mov ecx, dword ptr [ebp + 32]
    cmp ecx, dword ptr [ebx + {message}]
    jne 7f
    cmp ecx, {stance_message}
    je .Lstance
.Lroute_unit:
    cmp dword ptr [ebp + 32], 525
    je .Lattack
    jmp .Lmobile
.Lsingle_unit:
    cmp dword ptr [ebx + {action}], {attack_action}
    je .Lattack
    cmp dword ptr [ebx + {action}], {stance_action}
    je .Lstance
    cmp dword ptr [ebx + {action}], {mode_action}
    je .Lmode
    cmp dword ptr [ebx + {action}], {power_on_self}
    je .Lpower
    cmp dword ptr [ebx + {action}], {power_on_location}
    je .Lpower
    cmp dword ptr [ebx + {action}], {power_on_object}
    je .Lpower
    cmp dword ptr [ebx + {action}], {unload_action}
    je .Lunload
    cmp dword ptr [ebx + {action}], {formation}
    jne .Lordinary_move
    // Resolve every extra member again at the same simulation step. Never
    // select a recycled, foreign, garrisoned or immobile object.
    mov edi, dword ptr [ebx + {args} + 20]
    test edi, edi
    jz 7f
    cmp edi, {max_followers}
    ja 7f
    mov ebp, eax
.Lformation_next:
    dec edi
    mov edx, dword ptr [ebx + edi * 4 + {followers}]
    mov eax, dword ptr [esi + {thing_list}]
    mov ecx, {max_things}
.Lformation_find:
    test eax, eax
    jz 7f
    cmp dword ptr [eax + {object_id}], edx
    je .Lformation_member
    mov eax, dword ptr [eax + {next}]
    dec ecx
    jnz .Lformation_find
    jmp 7f
.Lformation_member:
    mov edx, dword ptr [ebx + {thing_vtable}]
    cmp dword ptr [eax], edx
    jne 7f
    mov edx, dword ptr [ebx + {owner}]
    cmp dword ptr [eax + {object_owner}], edx
    jne 7f
    test dword ptr [eax + {garrison_word}], {garrison_mask}
    jnz 7f
    mov ecx, dword ptr [eax + {container_id}]
    test ecx, ecx
    jz .Lformation_mobile
    cmp ecx, -1
    jne 7f
.Lformation_mobile:
    mov ecx, dword ptr [eax + {ai}]
    test ecx, ecx
    jz 7f
    cmp dword ptr [ecx + {ai_state}], 0
    je 7f
    mov eax, dword ptr [ecx]
    mov edx, dword ptr [ebx + {move_function}]
    cmp dword ptr [eax + {move_slot}], edx
    jne 7f
    test edi, edi
    jnz .Lformation_next
    mov eax, ebp
    jmp .Lmobile
.Lordinary_move:
    cmp dword ptr [ebx + {action}], {move_action}
    jne 7f
.Lmobile:
    mov ecx, dword ptr [eax + {ai}]
    test ecx, ecx
    jz 7f
    cmp dword ptr [ecx + {ai_state}], 0
    je 7f
    mov eax, dword ptr [ecx]
    mov edx, dword ptr [ebx + {move_function}]
    cmp dword ptr [eax + {move_slot}], edx
    jne 7f
    cmp dword ptr [ebx + {action}], {batch_action}
    je .Lbatch_checked
.Lvalidated:
    mov edi, esp
    and esp, -16
    sub esp, 528
    fxsave [esp]
    jmp .Lsubmit

.Lstance:
    mov ecx, dword ptr [eax + {stances}]
    test ecx, ecx
    jz 7f
    mov edx, dword ptr [ebx + {stance_vtable}]
    cmp dword ptr [ecx], edx
    jne 7f
    cmp dword ptr [ecx + {module_object}], eax
    jne 7f
    mov edx, dword ptr [ebx + {args}]
    cmp edx, 3
    ja 7f
    // A member already in this stance does not complete the whole batch.
    cmp dword ptr [ebx + {action}], {batch_action}
    je .Lbatch_checked
    cmp dword ptr [ecx + {stance_value}], edx
    je .Laccepted
    mov edi, esp
    and esp, -16
    sub esp, 528
    fxsave [esp]
    jmp .Lsubmit

.Lmode:
    mov edx, dword ptr [ebx + {args} + 20]
    cmp edx, 1
    ja 7f
    xor ecx, ecx
    test dword ptr [eax + {toggle_status_word}], {toggle_status_mask}
    setne cl
    cmp ecx, edx
    je .Laccepted

.Lpower:
    mov esi, eax
    mov ecx, dword ptr [ebx + {power_registry}]
    mov ecx, dword ptr [ecx]
    test ecx, ecx
    jz 7f
    mov edi, esp
    and esp, -16
    sub esp, 528
    fxsave [esp]
    push dword ptr [ebx + {args}]
    call dword ptr [ebx + {power_lookup}]
    test eax, eax
    jz .Lrestore_rejected
    mov ebp, eax
    mov eax, dword ptr [ebp + {power_data}]
    test eax, eax
    jz .Lrestore_rejected
    mov edx, dword ptr [ebx + {args} + 4]
    cmp dword ptr [eax + {power_type}], edx
    jne .Lrestore_rejected
    mov eax, dword ptr [eax + {asset_name}]
    test eax, eax
    jz .Lrestore_rejected
    mov edx, dword ptr [ebx + {args}]
    cmp dword ptr [eax + {asset_hash}], edx
    jne .Lrestore_rejected
    push ebp
    mov ecx, esi
    call dword ptr [ebx + {find_unit_power}]
    test eax, eax
    jz .Lrestore_rejected
    mov ecx, eax
    mov edx, dword ptr [ecx]
    call dword ptr [edx + {power_ready_slot}]
    fld1                           // Match the engine order's readiness check.
    fcomip st(0), st(1)
    fstp st(0)
    ja .Lrestore_rejected
    jp .Lrestore_rejected
    mov ecx, dword ptr [ebx + {power_manager}]
    mov ecx, dword ptr [ecx]
    test ecx, ecx
    jz .Lrestore_rejected
    cmp dword ptr [ebx + {action}], {power_on_object}
    je .Lpower_object
    cmp dword ptr [ebx + {action}], {power_on_location}
    je .Lpower_location
    push 1
    push ebp
    push esi
    call dword ptr [ebx + {can_power_function}]
    jmp .Lpower_validated

.Lattack:
    mov esi, eax
    mov edi, esp
    and esp, -16
    sub esp, 528
    fxsave [esp]
    // Both kinds of object orders resolve a current Thing by ID.
.Lpower_object:
    mov eax, dword ptr [ebx + {logic}]
    mov eax, dword ptr [eax + {thing_list}]
    mov edx, {max_things}
.Lfind_target:
    test eax, eax
    jz .Lrestore_rejected
    push ecx
    mov ecx, dword ptr [ebx + {args} + 8]
    cmp dword ptr [eax + {object_id}], ecx
    pop ecx
    je .Ltarget_found
    mov eax, dword ptr [eax + {next}]
    dec edx
    jnz .Lfind_target
    jmp .Lrestore_rejected
.Ltarget_found:
    cmp eax, esi
    je .Lrestore_rejected
    mov edx, dword ptr [ebx + {thing_vtable}]
    cmp dword ptr [eax], edx
    jne .Lrestore_rejected
    cmp dword ptr [ebx + {action}], {batch_action}
    je .Lattack_object
    cmp dword ptr [ebx + {action}], {attack_action}
    je .Lattack_object
    push 1
    push ebp
    push eax
    push esi
    call dword ptr [ebx + {can_power_object}]
    jmp .Lpower_validated

.Lattack_object:
    // Do not follow a recycled ID, a captured building, a hidden target
    // or an infantry unit which boarded a transport while waiting.
    cmp eax, dword ptr [ebx + {args}]
    jne .Lrestore_rejected
    mov edx, dword ptr [ebx + {args} + 4]
    cmp dword ptr [eax + {object_owner}], edx
    jne .Lrestore_rejected
    mov edx, dword ptr [ebx + {args} + 12]
    cmp dword ptr [eax + {object_template}], edx
    jne .Lrestore_rejected
    test dword ptr [eax + {garrison_word}], {garrison_mask}
    jnz .Lrestore_rejected
    mov edx, dword ptr [eax + {container_id}]
    test edx, edx
    jz .Lattack_visible
    cmp edx, -1
    jne .Lrestore_rejected
.Lattack_visible:
    test dword ptr [esi + {no_attack_word}], {no_attack_mask}
    jnz .Lrestore_rejected
    // Recheck both weapon flags before applying the sampled distance limits.
    test dword ptr [esi + {toggle_status_word}], {toggle_status_mask}
    setnz cl
    test dword ptr [esi + {shrunk_word}], {shrunk_mask}
    setnz dl
    add dl, dl
    or cl, dl
    cmp cl, byte ptr [ebx + {args} + 17]
    jne .Lrestore_rejected
    mov edx, dword ptr [eax + {shroud}]
    test edx, edx
    jz .Lrestore_rejected
    lea ecx, [eax + {shroud_owner}]
    cmp dword ptr [edx + 4], ecx
    jne .Lrestore_rejected
    movzx ecx, byte ptr [ebx + {args} + 16]
    cmp ecx, {max_players}
    jae .Lrestore_rejected
    mov ecx, dword ptr [edx + {shroud_states} + ecx * 4]
    dec ecx
    cmp ecx, 1                     // Only fully or partially visible.
    ja .Lrestore_rejected
    mov ecx, dword ptr [eax + {body}]
    mov edx, dword ptr [esi + {body}]
    test ecx, ecx
    jz .Lrestore_rejected
    test edx, edx
    jz .Lrestore_rejected
    xorps xmm0, xmm0
    ucomiss xmm0, dword ptr [ecx + 4]
    jp .Lrestore_rejected
    jae .Lrestore_rejected
    ucomiss xmm0, dword ptr [edx + 4]
    jp .Lrestore_rejected
    jae .Lrestore_rejected
    movss xmm0, dword ptr [eax + {position}]
    movss xmm1, dword ptr [eax + {position} + 4]
    subss xmm0, dword ptr [esi + {position}]
    subss xmm1, dword ptr [esi + {position} + 4]
    mulss xmm0, xmm0
    mulss xmm1, xmm1
    addss xmm0, xmm1
    ucomiss xmm0, dword ptr [ebx + {args} + 20]
    jp .Lrestore_rejected
    ja .Lrestore_rejected
    movzx ecx, word ptr [ebx + {args} + 18]
    cvtsi2ss xmm1, ecx
    mulss xmm1, xmm1
    ucomiss xmm0, xmm1
    jb .Lrestore_rejected
    mov ecx, dword ptr [esi + {ai}]
    test ecx, ecx
    jz .Lrestore_rejected
    cmp dword ptr [ecx + {module_object}], esi
    jne .Lrestore_rejected
    cmp dword ptr [ecx + {ai_state}], 0
    je .Lrestore_rejected
    mov edx, dword ptr [ecx]
    mov edx, dword ptr [edx + {attack_slot}]
    cmp edx, dword ptr [ebx + {attack_function}]
    jne .Lrestore_rejected
    add ecx, {order_interface}
    mov edx, dword ptr [ecx]
    test edx, edx
    jz .Lrestore_rejected
    mov edx, dword ptr [edx]
    cmp edx, dword ptr [ebx + {order_dispatch}]
    jne .Lrestore_rejected
    cmp dword ptr [ebx + {action}], {batch_action}
    jne .Lsubmit
    fxrstor [esp]
    mov esp, edi
    jmp .Lbatch_checked

.Lpower_location:
    lea eax, [ebx + {args} + 8]
    push 1
    push 0
    push ebp
    cmp dword ptr [ebx + {args} + 4], 1
    jne .Lwithout_angle
    push dword ptr [ebx + {args} + 20]
    push eax
    push esi
    call dword ptr [ebx + {can_power_angle}]
    jmp .Lpower_validated
.Lwithout_angle:
    push eax
    push esi
    call dword ptr [ebx + {can_power_location}]

.Lpower_validated:
    test al, al
    jz .Lrestore_rejected
    jmp .Lsubmit

.Lunload:
    test dword ptr [eax + {occupied_word}], {occupied_mask}
    jz 7f
    mov esi, eax
    mov edi, esp
    and esp, -16
    sub esp, 528
    fxsave [esp]
    mov ecx, esi
    call dword ptr [ebx + {get_contain}]
    test eax, eax
    jz .Lrestore_rejected
    cmp dword ptr [eax - {contain_owner}], esi
    jne .Lrestore_rejected
    mov edx, dword ptr [eax]
    mov ecx, dword ptr [ebx + {unload_passengers}]
    cmp dword ptr [edx + {contain_unload_slot}], ecx
    jne .Lrestore_rejected
    jmp .Lsubmit

.Lproduction:
    mov ecx, dword ptr [eax + {object_template}]
    test ecx, ecx
    jz 7f
    mov edx, dword ptr [ebx + {args} + 4]
    cmp dword ptr [ecx + {template_hash}], edx
    jne 7f
    mov esi, eax
    mov ecx, dword ptr [ebx + {template_registry}]
    mov ecx, dword ptr [ecx]
    test ecx, ecx
    jz 7f
    mov edi, esp
    and esp, -16
    sub esp, 528
    fxsave [esp]
    push dword ptr [ebx + {args}]
    call dword ptr [ebx + {template_lookup}]
    test eax, eax
    jz .Lrestore_rejected
    mov edx, dword ptr [ebx + {args}]
    cmp dword ptr [eax + {template_hash}], edx
    jne .Lrestore_rejected
    mov ebp, eax
    mov eax, dword ptr [ebp + 0x14]
    test eax, eax
    jz .Lrestore_rejected
    push dword ptr [eax + 0x130]    // Template's production queue type.
    mov ecx, esi
    call dword ptr [ebx + {get_producer}]
    test eax, eax
    jz .Lrestore_rejected
    mov edx, dword ptr [ebx + {production_interface}]
    cmp dword ptr [eax], edx
    jne .Lrestore_rejected
    cmp dword ptr [eax - 0x1c], esi
    jne .Lrestore_rejected
    mov esi, eax
    cmp dword ptr [ebx + {action}], {place_structure}
    je .Lplace_structure

    // Keep the producer's eligibility checks. Its queue type is the
    // final integer used by the UI for both 517 and 519.
    mov ecx, esi
    push ebp
    call dword ptr [edx + 0x90]
    test al, al
    jnz .Lrestore_rejected
    mov ecx, esi
    mov edx, dword ptr [esi]
    push ebp
    call dword ptr [edx]
    test eax, eax
    jnz .Lrestore_rejected
    mov ecx, esi
    mov edx, dword ptr [esi]
    call dword ptr [edx + {queue_type_slot}]    // Same queue getter as the local production UI.
    mov dword ptr [esp + 512], eax
    jmp .Lsubmit

.Lplace_structure:
    test dword ptr [ebp + 0xc0], 0x200
    jz .Lrestore_rejected
    mov ecx, esi
    call dword ptr [edx + 0x44]    // Is there a finished structure ready to place?
    test al, al
    jz .Lrestore_rejected
    mov ecx, esi
    mov edx, dword ptr [esi]
    call dword ptr [edx + 0x78]
    test eax, eax
    jz .Lrestore_rejected
    cmp dword ptr [eax + 0x0c], 1
    jne .Lrestore_rejected
    cmp dword ptr [eax + 0x10], ebp
    jne .Lrestore_rejected
    jmp .Lsubmit

.Lbuilding_control:
    mov edx, dword ptr [eax + {object_template}]
    test edx, edx
    jz 7f
    test dword ptr [edx + {structure_kind}], {structure_mask}
    jz 7f
    test dword ptr [eax + {building_status}], {inactive_building_mask}
    jnz 7f
    test dword ptr [eax + {building_flags}], {unavailable_building_mask}
    jnz 7f
    cmp dword ptr [ebx + {action}], {rally}
    je .Lvalidated
    cmp dword ptr [ebx + {action}], {upgrade_clearance}
    jne .Lmaintenance
    mov ecx, dword ptr [ebx + {args} + 4]
    cmp dword ptr [edx + {template_hash}], ecx
    jne 7f
    jmp .Lvalidated
.Lmaintenance:
    cmp dword ptr [ebx + {action}], {repair_action}
    je .Lrepair
    test dword ptr [eax + {building_status}], {cannot_be_sold}
    jnz 7f
    test dword ptr [edx + {unsaleable_kind}], {unsaleable_mask}
    jnz 7f
    mov ecx, dword ptr [ebx + {sell_manager}]
    mov ecx, dword ptr [ecx]
    test ecx, ecx
    jz 7f
    mov edx, dword ptr [ebx + {sell_vtable}]
    cmp dword ptr [ecx], edx
    jne 7f
    mov edi, esp
    and esp, -16
    sub esp, 528
    fxsave [esp]
    jmp .Lsubmit

.Lrepair:
    mov ecx, dword ptr [eax + {repair_module}]
    test ecx, ecx
    jz 7f
    mov edx, dword ptr [ebx + {repair_vtable}]
    cmp dword ptr [ecx], edx
    jne 7f
    cmp dword ptr [ecx + {module_object}], eax
    jne 7f
    mov edx, dword ptr [ecx + {repair_flags}]
    and edx, 1
    cmp edx, dword ptr [ebx + {args}]
    je .Laccepted
    mov edi, esp
    and esp, -16
    sub esp, 528
    fxsave [esp]
    jmp .Lsubmit

// One player-stream writer for every validated action. EDI saves the original
// stack, EBX the record. Scratch beyond FXSAVE holds the queue type (+512),
// whether selection must be restored (+516) and remaining arguments (+520).
.Lsubmit:
    mov ecx, dword ptr [ebx + {player_messages}]
    mov ecx, dword ptr [ecx]
    test ecx, ecx
    jz .Lrestore_rejected
    cmp dword ptr [ebx + {message} + 4], {max_args}
    ja .Lrestore_rejected
    mov dword ptr [esp + 516], 0
    // Stance carries an explicit count and IDs and never changes selection.
    cmp dword ptr [ebx + {message}], {stance_message}
    je .Lsend_order
    cmp dword ptr [ebx + {action}], {batch_action}
    je .Lcheck_selection
    cmp dword ptr [ebx + {action}], {formation}
    je .Lcheck_selection
    cmp dword ptr [ebx + {action}], {move_action}
    je .Lcheck_selection
    cmp dword ptr [ebx + {action}], {attack_action}
    jne .Lsend_order

.Lcheck_selection:
    mov eax, dword ptr [ebx + {owner}]
    cmp dword ptr [eax + {player_order_mode}], 0
    jne .Lbusy
    // A pending player selection would make the sampled group obsolete.
    // Follow the stream's tail towards its head, without modifying it.
    mov eax, dword ptr [ecx + 0x28]
    mov edx, 256
.Lpending:
    test eax, eax
    jz .Lcheck_group
    dec edx
    jz .Lbusy
    mov esi, dword ptr [eax + 0x0c]
    cmp esi, 559
    je .Lbusy
    cmp esi, 554
    je .Lbusy
    sub esi, 501
    cmp esi, 8
    jbe .Lbusy
    mov eax, dword ptr [eax + 4]
    jmp .Lpending
.Lcheck_group:
    mov eax, dword ptr [ebx + {owner}]
    mov eax, dword ptr [eax + {player_group}]
    cmp eax, dword ptr [ebx + {selection_group}]
    jne .Lbusy
    mov edx, dword ptr [ebx + {selection_count}]
    cmp edx, {max_selected}
    ja .Lrestore_rejected
    test eax, eax
    jz .Lselect_actor
    mov esi, dword ptr [eax + {ids_start}]
    cmp esi, dword ptr [ebx + {selection_start}]
    jne .Lbusy
    lea ebp, [esi + edx * 4]
    cmp ebp, dword ptr [eax + {ids_end}]
    jne .Lbusy
.Lcompare_ids:
    test edx, edx
    jz .Lselect_actor
    dec edx
    mov ebp, dword ptr [esi + edx * 4]
    cmp ebp, dword ptr [ebx + edx * 4 + {selection_ids}]
    jne .Lbusy
    jmp .Lcompare_ids

.Lselect_actor:
    cmp dword ptr [ebx + {action}], {batch_action}
    jne .Lselect_single
    cmp dword ptr [ebx + {batch_mode}], {group_mode}
    jne .Lroute_send
    // Use the same ordered IDs just revalidated. No per-actor order loop.
    call .Lbegin_selection
    test esi, esi
    jz .Lrestore_rejected
    mov dword ptr [esp + 516], 1
    xor ebp, ebp
.Lselect_batch:
    imul eax, ebp, {step_bytes}
    push dword ptr [ebx + eax + {route_steps} + 4]
    mov ecx, esi
    call dword ptr [ebx + {append_object_id}]
    inc ebp
    cmp ebp, dword ptr [ebx + {batch_count}]
    jb .Lselect_batch
    jmp .Lsend_order
.Lselect_single:
    // 502 replaces the simulation group silently, including when restoring
    // an empty selection. No mouse input, focus change or team hotkey.
    call .Lbegin_selection
    test esi, esi
    jz .Lrestore_rejected
    push dword ptr [ebx + {id}]
    mov ecx, esi
    call dword ptr [ebx + {append_object_id}]
    mov dword ptr [esp + 516], 1
    cmp dword ptr [ebx + {action}], {formation}
    jne .Lsend_order
    xor ebp, ebp
.Lselect_followers:
    push dword ptr [ebx + ebp * 4 + {followers}]
    mov ecx, esi
    call dword ptr [ebx + {append_object_id}]
    inc ebp
    cmp ebp, dword ptr [ebx + {args} + 20]
    jb .Lselect_followers

.Lsend_order:
    mov ecx, dword ptr [ebx + {player_messages}]
    mov ecx, dword ptr [ecx]
    push dword ptr [ebx + {message}]
    call dword ptr [ebx + {append_message}]
    test eax, eax
    jz .Lorder_failed
    mov esi, eax
    mov eax, dword ptr [ebx + {message} + 4]
    mov dword ptr [esp + 520], eax
    lea ebp, [ebx + {message} + 8]
.Largument:
    cmp dword ptr [esp + 520], 0
    je .Lsent
    mov edx, dword ptr [ebp]
    mov eax, dword ptr [ebp + 4]
    cmp edx, {arg_position}
    je .Lposition
    cmp edx, {arg_object}
    je .Lobject
    cmp edx, {arg_bool}
    je .Lboolean
    cmp edx, {arg_float}
    je .Lfloat
    cmp edx, {arg_int}
    je .Linteger
    cmp edx, {arg_queue}
    jne .Luncertain
    mov eax, dword ptr [esp + 512]
.Linteger:
    mov edx, dword ptr [ebx + {append_integer}]
    jmp .Lappend
.Lposition:
    lea eax, [ebp + 4]
    mov edx, dword ptr [ebx + {append_position}]
    jmp .Lappend
.Lobject:
    mov edx, dword ptr [ebx + {append_object_id}]
    jmp .Lappend
.Lboolean:
    mov edx, dword ptr [ebx + {append_bool}]
    jmp .Lappend
.Lfloat:
    mov edx, dword ptr [ebx + {append_float}]
.Lappend:
    push eax
    mov ecx, esi
    call edx
    add ebp, {arg_bytes}
    dec dword ptr [esp + 520]
    jmp .Largument

.Lorder_failed:
    cmp dword ptr [esp + 516], 0
    je .Lrestore_rejected
    mov dword ptr [esp + 516], 2
.Lsent:
    cmp dword ptr [esp + 516], 0
    je .Lrestore
    call .Lbegin_selection
    test esi, esi
    jz .Luncertain
    xor ebp, ebp
.Lrestore_ids:
    cmp ebp, dword ptr [ebx + {selection_count}]
    jae .Lrestored
    push dword ptr [ebx + ebp * 4 + {selection_ids}]
    mov ecx, esi
    call dword ptr [ebx + {append_object_id}]
    inc ebp
    jmp .Lrestore_ids
.Lrestored:
    cmp dword ptr [esp + 516], 2
    je .Luncertain
    jmp .Lrestore

// 559 takes (new mode, expected mode). No yield to another producer
// between entering the mode, supplying each typed order and releasing it.
.Lroute_send:
    mov ebp, dword ptr [ebx + {batch_mode}]
    call .Lroute_mode
    test esi, esi
    jz .Lrestore_rejected
    mov dword ptr [esp + 516], 1
    mov dword ptr [esp + 520], 0
    mov dword ptr [esp + 524], 0
.Lroute_item:
    imul ebp, dword ptr [esp + 520], {step_bytes}
    lea ebp, [ebx + ebp + {route_steps}]
    mov eax, dword ptr [ebp + 4]
    cmp eax, dword ptr [esp + 524]
    je .Lroute_order
    mov dword ptr [esp + 524], eax
    call .Lbegin_selection
    test esi, esi
    jz .Lroute_partial
    push dword ptr [ebp + 4]
    mov ecx, esi
    call dword ptr [ebx + {append_object_id}]
.Lroute_order:
    mov ecx, dword ptr [ebx + {player_messages}]
    mov ecx, dword ptr [ecx]
    push dword ptr [ebp + 32]
    call dword ptr [ebx + {append_message}]
    test eax, eax
    jz .Lroute_partial
    mov ecx, eax
    cmp dword ptr [ebp + 32], 525
    je .Lroute_attack
    lea eax, [ebp + 8]
    push eax
    call dword ptr [ebx + {append_position}]
    jmp .Lroute_next
.Lroute_attack:
    push dword ptr [ebp + 16]
    call dword ptr [ebx + {append_object_id}]
.Lroute_next:
    inc dword ptr [esp + 520]
    mov eax, dword ptr [esp + 520]
    cmp eax, dword ptr [ebx + {batch_count}]
    jb .Lroute_item
    jmp .Lroute_close
.Lroute_partial:
    mov dword ptr [esp + 516], 2
.Lroute_close:
    xor ebp, ebp
    call .Lroute_mode
    test esi, esi
    jnz .Lsent
    // No end message was allocated. Try once to release our mode before
    // restoring the selection. Even on recovery, report an uncertain result.
    call .Lroute_mode
    jmp .Lorder_failed
.Lroute_mode:
    mov ecx, dword ptr [ebx + {player_messages}]
    mov ecx, dword ptr [ecx]
    push 559
    call dword ptr [ebx + {append_message}]
    mov esi, eax
    test esi, esi
    jz .Lselection_done
    push ebp
    mov ecx, esi
    call dword ptr [ebx + {append_integer}]
    mov eax, dword ptr [ebx + {batch_mode}]
    sub eax, ebp
    push eax
    mov ecx, esi
    call dword ptr [ebx + {append_integer}]
    ret

.Lbegin_selection:
    mov ecx, dword ptr [ebx + {player_messages}]
    mov ecx, dword ptr [ecx]
    push {select_silent}
    call dword ptr [ebx + {append_message}]
    mov esi, eax
    test esi, esi
    jz .Lselection_done
    push 1
    mov ecx, esi
    call dword ptr [ebx + {append_bool}]
    push 0
    mov ecx, esi
    call dword ptr [ebx + {append_bool}]
.Lselection_done:
    ret

.Lbusy:
    fxrstor [esp]
    mov esp, edi
    mov dword ptr [ebx + {state}], {busy}
    jmp 9f
.Luncertain:
    fxrstor [esp]
    mov esp, edi
    jmp 8f

.Lrestore_rejected:
    fxrstor [esp]
    mov esp, edi
    jmp 7f
.Lrestore:
    fxrstor [esp]
    mov esp, edi
.Laccepted:
    mov dword ptr [ebx + {state}], {accepted}
    jmp 9f
7:
    mov dword ptr [ebx + {state}], {rejected}
    jmp 9f
8:
    mov dword ptr [ebx + {state}], {expired}
9:
    popal
    popfd
    .byte 0xe9                     // Relative tail jump to the original update.
    .long 0
{end}:
