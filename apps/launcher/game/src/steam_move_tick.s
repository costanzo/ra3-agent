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
    lea eax, [ebx + {target}]
    push eax
    call edx                       // Verified thiscall, callee removes both arguments.
    fxrstor [esp]
    mov esp, edi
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
