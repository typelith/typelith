import { swiftTransport } from "@typelith/bindgen-darwin";
import { installTransport } from "../gen/macos.gen.js";

installTransport(swiftTransport("LapisAppServices"));
export { Application, Completion, Desktop, LaunchObserver, LocaleObserver, LoginItem } from "../gen/macos.gen.js";
