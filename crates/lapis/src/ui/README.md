# UI tree and scene producer

`tree::Ui` owns nodes, styles and text. After a layout, `producer::Producer` writes what changed into a transaction for the compositor. The producer advances its baseline only when the session has accepted the transaction, so a refused one is prepared again. `UiHitTree` finds the element at a point from the layout and the state on the screen. All of it stays on the thread that created it.
