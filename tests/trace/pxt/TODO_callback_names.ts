// Imported from https://github.com/microsoft/pxt
// tests/runtime-trace-tests/cases/TODO_callback_names.ts @ 7a6ed7ae5b6132fa3af133686f65c7c096de26e1.
// Copyright (c) Microsoft Corporation. MIT licence, see ./LICENSE and
// tests/trace/third_party/NOTICE.md.
// (Upstream "TODO_" marks a known ts2py/py2ts translation gap, not a TypeScript issue.)
// Code unchanged; only this header (and a final newline) added.

// e.g.: controller.anyButton.onEvent(ControllerButtonEvent.Pressed, handler)
enum ControllerButtonEvent {
    Pressed,
    Released
}
class Button {
    public onEvent(eventType: ControllerButtonEvent, callback: (a: number) => boolean) {
        console.log(callback(3) ? "t" : "f")
    }
}
class Controller {
    anyButton = new Button()
    constructor() {
    }
}

let controller: Controller = new Controller()
controller.anyButton.onEvent(ControllerButtonEvent.Pressed, (b: number) => {
    return true
})
controller.anyButton.onEvent(ControllerButtonEvent.Released, function some_callback(b: number) {
    return false
})

// e.g.: sprites.onOverlap(SpriteKind.Player, SpriteKind.Projectile, handler)
enum SpriteKind {
    Player,
    Projectile
}
class Sprites {
    public onOverlap(kind1: SpriteKind, kind2: SpriteKind, handler: () => void) {
    }
}
let sprites = new Sprites()
sprites.onOverlap(SpriteKind.Player, SpriteKind.Projectile, () => { });

class Player {
    public onChat(msg: string, handler: () => boolean) {
        console.log(handler() ? "t" : "f")
    }
}
let player = new Player()
player.onChat("run", function () { return true })
