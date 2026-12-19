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
    cmp dword ptr [ebx + {action}], {sell_action}
    je .Lbuilding_control
    cmp dword ptr [ebx + {action}], {repair_action}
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
    cmp dword ptr [ebx + {action}], {move_action}
    jne 7f
    mov ecx, dword ptr [eax + {ai}]
    test ecx, ecx
    jz 7f
    cmp dword ptr [ecx + {ai_state}], 0
    je 7f
    mov eax, dword ptr [ecx]
    mov edx, dword ptr [ebx + {move_function}]
    cmp dword ptr [eax + {move_slot}], edx
    jne 7f
    mov edi, esp
    and esp, -16
    sub esp, 512
    fxsave [esp]
    push 0                         // Player command source.
    lea eax, [ebx + {args}]
    push eax
    call edx                       // Verified thiscall, callee removes both arguments.
    jmp .Lrestore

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
    cmp dword ptr [ecx + {stance_value}], edx
    je .Laccepted
    mov edi, esp
    and esp, -16
    sub esp, 512
    fxsave [esp]
    push edx
    call dword ptr [ebx + {stance_function}]
    jmp .Lrestore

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
    mov dword ptr [esp + 512], 0    // Current object target, if any.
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
    sub esp, 512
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
    cmp dword ptr [ebx + {action}], {attack_action}
    je .Lattack_object
    mov dword ptr [esp + 512], eax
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
    mov edx, dword ptr [eax + {shroud}]
    test edx, edx
    jz .Lrestore_rejected
    lea ecx, [eax + {shroud_owner}]
    cmp dword ptr [edx + 4], ecx
    jne .Lrestore_rejected
    mov ecx, dword ptr [ebx + {args} + 16]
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
    // Same single-unit AttackObject order as Steam 1.12 RVA 0x35e141.
    // The engine checks the order. Submission does not imply a hit.
    push 0
    push 0x7fffffff
    push eax
    call dword ptr [ebx + {order_attack}]
    jmp .Lrestore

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
    mov eax, 0x7f7fffff            // Engine sentinel for no target angle.
    xor ecx, ecx
    mov edx, dword ptr [esp + 512]
    cmp dword ptr [ebx + {action}], {power_on_location}
    jne .Ldispatch_power
    lea ecx, [ebx + {args} + 8]
    cmp dword ptr [ebx + {args} + 4], 1
    jne .Ldispatch_power
    mov eax, dword ptr [ebx + {args} + 20]
.Ldispatch_power:
    push eax
    push 0
    push ecx
    push edx
    push 0                         // Use the normal availability rules.
    push 0                         // Player command source.
    push ebp
    mov ecx, esi
    call dword ptr [ebx + {power_function}]
    jmp .Lrestore

.Lunload:
    test dword ptr [eax + {occupied_word}], {occupied_mask}
    jz 7f
    mov esi, eax
    mov edi, esp
    and esp, -16
    sub esp, 512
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
    push 0
    mov ecx, eax
    call dword ptr [ebx + {unload_passengers}]
    jmp .Lrestore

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

    // Normal unit/structure queue commands use the producer's eligibility
    // checks and insert through ProductionUpdate.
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
    mov eax, dword ptr [esi + 0x1c]
    mov dword ptr [esp + 512], eax
    mov ecx, esi
    mov edx, dword ptr [esi]
    push 0
    push 0
    push 0
    push 0
    push 0
    push dword ptr [ebx + {empty_game_string}]
    push dword ptr [ebx + {args} + 8]  // Native queue modifier: 0 = one, 1 = five.
    push ebp
    call dword ptr [edx + 0x24]
    mov eax, dword ptr [esp + 512]
    cmp dword ptr [esi + 0x1c], eax
    jbe .Lrestore_rejected
    jmp .Lrestore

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
    cmp dword ptr [ebx + {args}], {allied_refinery}
    je .Lplace_refinery
    lea eax, [ebx + {args} + 8]
    lea edx, [ebx + {args} + 20]
    mov ecx, esi
    push 1
    push edx
    push eax
    mov edx, dword ptr [esi]
    call dword ptr [edx + 0x48]    // Game checks build radius, terrain and obstructions.
    test eax, eax
    jz .Lrestore_rejected
    jmp .Lrestore

.Lplace_refinery:
    // Creating the refinery directly before the simulation step can leave
    // it without dock points. Submit the same single-site order as the UI.
    // All producer/owner/ready checks above must precede message creation.
    mov ecx, dword ptr [ebx + {player_messages}]
    mov ecx, dword ptr [ecx]
    test ecx, ecx
    jz .Lrestore_rejected
    push {player_place_structure}
    call dword ptr [ebx + {append_message}]
    test eax, eax
    jz .Lrestore_rejected
    mov esi, eax
    push dword ptr [ebx + {id}]          // Construction yard object ID.
    mov ecx, esi
    call dword ptr [ebx + {append_object_id}]
    push dword ptr [ebx + {args}]        // Structure template hash.
    mov ecx, esi
    call dword ptr [ebx + {append_integer}]
    push 1                               // One position and facing.
    mov ecx, esi
    call dword ptr [ebx + {append_integer}]
    lea eax, [ebx + {args} + 8]
    push eax
    mov ecx, esi
    call dword ptr [ebx + {append_position}]
    push dword ptr [ebx + {args} + 20]
    mov ecx, esi
    call dword ptr [ebx + {append_float}]
    // Accepted means queued. A fresh observation must confirm placement.
    jmp .Lrestore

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
    sub esp, 512
    fxsave [esp]
    push eax
    call dword ptr [ebx + {sell_function}]
    jmp .Lrestore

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
    sub esp, 512
    fxsave [esp]
    test edx, edx
    jnz .Lstop_repair
    mov edx, dword ptr [eax + {object_owner}]
    push dword ptr [edx + 0x20]     // Issuing player index.
    push 0
    call dword ptr [ebx + {repair_start}]
    test al, al
    jz .Lrestore_rejected
    jmp .Lrestore
.Lstop_repair:
    call dword ptr [ebx + {repair_stop}]
    jmp .Lrestore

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
