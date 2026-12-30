import * as _lapis_1 from "@lapisui/core/jsx-runtime";
import { hostProps as _hostProps_1, restProps as _restProps_1 } from "@lapisui/core/compiler-runtime";
import { View, Text, Button } from '@lapisui/core';
import { Show, For } from '@lapisui/core';
function Item(_props_1) {
    const rest = _restProps_1(_props_1, ["title", "count"]);
    const snapshot = { label: _props_1.title };
    return _lapis_1.jsx(View, _hostProps_1("view", rest, { "class": "flex-row", children: [_lapis_1.jsx(Text, { children: [_lapis_1.expression(() => _props_1.title), ": ", _lapis_1.expression(() => (_props_1.count !== undefined ? _props_1.count : 1))] }), _lapis_1.jsx(Button, { "onClick": save, children: "Go & stop" })] }));
}
const App = () => _lapis_1.jsx(_lapis_1.Fragment, { children: [_lapis_1.jsx(Show, { get "when"() { return state.open; }, children: _lapis_1.jsx(Item, { get "title"() { return state.title; } }) }), _lapis_1.jsx(For, { "each": items, children: (item) => _lapis_1.jsx(Text, { children: _lapis_1.expression(() => item.name) }) })] });
