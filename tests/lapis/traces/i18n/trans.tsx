import { View, Text } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { renderNativeTest, traceNodeCalls } from "@lapisui/core/native-test";
import { Trans, plural } from "@typelith/i18n/macro";
import { i18n } from "@typelith/i18n/lapis";
// <Trans> rich text. One message for the whole sentence, elements numbered as tags (<0>…</0> / <0/>), and translations may move the tags; elements stay at the call site,
// their content replaced by the part of the translation inside the tag. After switching language refresh() rebuilds from the root and the element order follows the translation.
let clicks = 0;
function Notice(props: { name: string; count: number }) {
    return (<View class="flex flex-row gap-1">
      <Trans comment="Home page notice">
        Hi {props.name}, read <Text class="font-bold">the docs</Text> or <Button onClick={() => { clicks++; }}>ask</Button>
        ({plural(props.count, { one: "# new reply", other: "# new replies" })})<View class="w-2"/>
      </Trans>
    </View>);
}
function Plain() {
    return <View><Trans context="status">All <Text>done</Text></Trans></View>;
}
traceNodeCalls(true);
const app = renderNativeTest(() => <View><Notice name="Ann" count={3}/><Plain/></View>, { width: 320, height: 200 });
app.frame();
console.log("locale " + i18n.locale);
await i18n.setLocale("zh-Hans");
app.frame();
console.log("locale " + i18n.locale);
await i18n.setLocale("ru");
app.frame();
console.log("locale " + i18n.locale + ", clicks " + clicks);
app.stop();
console.log("end");
