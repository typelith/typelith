// Android: @lapisui/passkeys over `jni` of `lith:ffi` on Android 14+ framework CredentialManager (no AndroidX, no handwritten Java).
import { jni } from "lith:ffi";
import type * as Contract from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { activity, application, systemService } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import { Activity, Build_VERSION, Bundle, Context, Intent } from "../gen/android.gen.js";
import { decodeAuthenticationResponse, decodeRegistrationResponse, encodeCreationOptions, encodeRequestOptions, mapCredentialException } from "./android-map.js";

const CREDENTIAL_SERVICE = "credential"; // Context.CREDENTIAL_SERVICE (API 34)
const TYPE_PUBLIC_KEY = "androidx.credentials.TYPE_PUBLIC_KEY_CREDENTIAL";
const KEY_REQUEST_JSON = "androidx.credentials.BUNDLE_KEY_REQUEST_JSON";
const KEY_REG_RESPONSE = "androidx.credentials.BUNDLE_KEY_REGISTRATION_RESPONSE_JSON";
const KEY_AUTH_RESPONSE = "androidx.credentials.BUNDLE_KEY_AUTHENTICATION_RESPONSE_JSON";
const ACTION_CREDENTIAL_PROVIDER = "android.service.credentials.CredentialProviderService";

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

// API 34+ CredentialManager bindings are resolved lazily so minSdk 29 devices never look up API 34 classes.
function makeCreds34() {
  const CredentialManager = jni.find("android.credentials.CredentialManager");
  const CreateBuilder = jni.find("android.credentials.CreateCredentialRequest$Builder");
  const OptionBuilder = jni.find("android.credentials.CredentialOption$Builder");
  const GetBuilder = jni.find("android.credentials.GetCredentialRequest$Builder");
  const CreateResponse = jni.find("android.credentials.CreateCredentialResponse");
  const GetResponse = jni.find("android.credentials.GetCredentialResponse");
  const Credential = jni.find("android.credentials.Credential");
  const CreateException = jni.find("android.credentials.CreateCredentialException");
  const GetException = jni.find("android.credentials.GetCredentialException");
  const Throwable = jni.find("java.lang.Throwable");
  return {
    createCredential: CredentialManager.method("createCredential", {
      arguments: ["android.content.Context", "android.credentials.CreateCredentialRequest", "android.os.CancellationSignal?", "java.util.concurrent.Executor", "android.os.OutcomeReceiver"],
      return: "void",
    }),
    getCredential: CredentialManager.method("getCredential", {
      arguments: ["android.content.Context", "android.credentials.GetCredentialRequest", "android.os.CancellationSignal?", "java.util.concurrent.Executor", "android.os.OutcomeReceiver"],
      return: "void",
    }),
    newCreateBuilder: CreateBuilder.constructorMethod({ arguments: ["java.lang.String", "android.os.Bundle", "android.os.Bundle"] }),
    buildCreate: CreateBuilder.method("build", { arguments: [], return: "android.credentials.CreateCredentialRequest" }),
    newOptionBuilder: OptionBuilder.constructorMethod({ arguments: ["java.lang.String", "android.os.Bundle", "android.os.Bundle"] }),
    buildOption: OptionBuilder.method("build", { arguments: [], return: "android.credentials.CredentialOption" }),
    newGetBuilder: GetBuilder.constructorMethod({ arguments: ["android.os.Bundle"] }),
    addOption: GetBuilder.method("addCredentialOption", { arguments: ["android.credentials.CredentialOption"], return: "android.credentials.GetCredentialRequest$Builder" }),
    buildGet: GetBuilder.method("build", { arguments: [], return: "android.credentials.GetCredentialRequest" }),
    createResponseData: CreateResponse.method("getData", { arguments: [], return: "android.os.Bundle?" }),
    getResponseCredential: GetResponse.method("getCredential", { arguments: [], return: "android.credentials.Credential?" }),
    credentialData: Credential.method("getData", { arguments: [], return: "android.os.Bundle?" }),
    createErrType: CreateException.method("getType", { arguments: [], return: "java.lang.String?" }),
    getErrType: GetException.method("getType", { arguments: [], return: "java.lang.String?" }),
    errMessage: Throwable.method("getMessage", { arguments: [], return: "java.lang.String?" }),
    OutcomeReceiver: jni.find("android.os.OutcomeReceiver"),
  };
}
let cachedCreds34: ReturnType<typeof makeCreds34> | undefined;
const creds34 = () => cachedCreds34 ??= makeCreds34();

function hasProvider(): boolean {
  if (Build_VERSION.SDK_INT < 34) return false;
  using cm = systemService(CREDENTIAL_SERVICE);
  if (cm === null) return false;
  using pm = app().getPackageManager();
  if (pm === null) return false;
  using intent = Intent.create(ACTION_CREDENTIAL_PROVIDER);
  using services = pm.queryIntentServices(intent, 0);
  return !services.isEmpty();
}

function requestBundles(requestJson: string): { data: Bundle; candidate: Bundle } {
  const data = Bundle.create();
  data.putString(KEY_REQUEST_JSON, requestJson);
  const candidate = Bundle.create();
  candidate.putString(KEY_REQUEST_JSON, requestJson);
  return { data, candidate };
}

function ensureReady(): jni.Instance<"android.app.Activity"> {
  if (Build_VERSION.SDK_INT < 34) {
    throw new PlatformError("UNSUPPORTED_OS", "Android CredentialManager requires API 34+");
  }
  if (!hasProvider()) {
    throw new PlatformError("HARDWARE_UNAVAILABLE", "no CredentialProviderService installed (requires Google Play services or passkey provider)");
  }
  const rawAct = activity();
  if (rawAct === null) throw new PlatformError("INTERNAL", "no foreground Activity for CredentialManager");
  const act = new Activity(rawAct);
  if (act.isFinishing() || act.isDestroyed()) {
    act.close();
    throw new PlatformError("INTERNAL", "no foreground Activity for CredentialManager");
  }
  return act;
}

export const available: typeof Contract.available = async () => {
  try {
    app();
    return hasProvider();
  } catch (e) {
    throw javaError(e);
  }
};

export const create: typeof Contract.create = async request => {
  app();
  const requestJson = encodeCreationOptions(request);
  try {
    using act = ensureReady();
    using actCtx = act.as("android.content.Context");
    using rawCm = systemService(CREDENTIAL_SERVICE);
    if (rawCm === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "CredentialManager service unavailable");
    using cm = rawCm.as("android.credentials.CredentialManager");
    using executor = app().getMainExecutor();
    if (executor === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "main executor unavailable");
    const c = creds34();
    const { data, candidate } = requestBundles(requestJson);
    using _data = data;
    using _candidate = candidate;
    using builder = c.newCreateBuilder(TYPE_PUBLIC_KEY, data, candidate);
    using req = c.buildCreate(builder);
    const done = Promise.withResolvers<string | null>();
    // OutcomeReceiver runs on the main executor (UI thread): timeout: 0 ensures UI never blocks on TS.
    using receiver = c.OutcomeReceiver.implement({
      onResult: {
        arguments: ["java.lang.Object?"], return: "void", timeout: 0,
        call(raw) {
          using _raw = raw;
          if (raw === null) { done.reject(new PlatformError("CORRUPT", "empty passkey registration response")); return; }
          try {
            using resp = raw.as("android.credentials.CreateCredentialResponse");
            using rawData = c.createResponseData(resp);
            using respData = Bundle.$of(rawData);
            const json = respData?.getString(KEY_REG_RESPONSE) ?? null;
            if (json === null) done.reject(new PlatformError("INTERNAL", "missing registration response JSON"));
            else done.resolve(json);
          } catch (e) { done.reject(javaError(e)); }
        },
      },
      onError: {
        arguments: ["java.lang.Throwable?"], return: "void", timeout: 0,
        call(raw) {
          using _raw = raw;
          if (raw === null) { done.reject(new PlatformError("INTERNAL", "CredentialManager error")); return; }
          try {
            using err = raw.as("android.credentials.CreateCredentialException");
            const type = c.createErrType(err);
            const msg = c.errMessage(raw);
            const code = mapCredentialException(type);
            if (code === "USER_CANCELLED") done.resolve(null);
            else done.reject(new PlatformError(code, msg ?? type ?? "CredentialManager error"));
          } catch (e) { done.reject(javaError(e)); }
        },
      },
    }).ref();
    c.createCredential(cm, actCtx, req, null, executor, receiver);
    const json = await done.promise;
    return json === null ? null : decodeRegistrationResponse(json);
  } catch (e) {
    throw javaError(e);
  }
};

export const authenticate: typeof Contract.authenticate = async request => {
  app();
  const requestJson = encodeRequestOptions(request);
  try {
    using act = ensureReady();
    using actCtx = act.as("android.content.Context");
    using rawCm = systemService(CREDENTIAL_SERVICE);
    if (rawCm === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "CredentialManager service unavailable");
    using cm = rawCm.as("android.credentials.CredentialManager");
    using executor = app().getMainExecutor();
    if (executor === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "main executor unavailable");
    const c = creds34();
    const { data, candidate } = requestBundles(requestJson);
    using _data = data;
    using _candidate = candidate;
    using optBuilder = c.newOptionBuilder(TYPE_PUBLIC_KEY, data, candidate);
    using opt = c.buildOption(optBuilder);
    using empty = Bundle.create();
    using getBuilder = c.newGetBuilder(empty);
    using getBuilder2 = c.addOption(getBuilder, opt);
    using req = c.buildGet(getBuilder2);
    const done = Promise.withResolvers<string | null>();
    using receiver = c.OutcomeReceiver.implement({
      onResult: {
        arguments: ["java.lang.Object?"], return: "void", timeout: 0,
        call(raw) {
          using _raw = raw;
          if (raw === null) { done.reject(new PlatformError("CORRUPT", "empty passkey authentication response")); return; }
          try {
            using resp = raw.as("android.credentials.GetCredentialResponse");
            using cred = c.getResponseCredential(resp);
            using rawData = cred === null ? null : c.credentialData(cred);
            using credData = Bundle.$of(rawData);
            const json = credData?.getString(KEY_AUTH_RESPONSE) ?? null;
            if (json === null) done.reject(new PlatformError("INTERNAL", "missing authentication response JSON"));
            else done.resolve(json);
          } catch (e) { done.reject(javaError(e)); }
        },
      },
      onError: {
        arguments: ["java.lang.Throwable?"], return: "void", timeout: 0,
        call(raw) {
          using _raw = raw;
          if (raw === null) { done.reject(new PlatformError("INTERNAL", "CredentialManager error")); return; }
          try {
            using err = raw.as("android.credentials.GetCredentialException");
            const type = c.getErrType(err);
            const msg = c.errMessage(raw);
            const code = mapCredentialException(type);
            if (code === "USER_CANCELLED") done.resolve(null);
            else done.reject(new PlatformError(code, msg ?? type ?? "CredentialManager error"));
          } catch (e) { done.reject(javaError(e)); }
        },
      },
    }).ref();
    c.getCredential(cm, actCtx, req, null, executor, receiver);
    const json = await done.promise;
    return json === null ? null : decodeAuthenticationResponse(json);
  } catch (e) {
    throw javaError(e);
  }
};
