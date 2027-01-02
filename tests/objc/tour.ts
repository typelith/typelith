// A tour of `objc` of lith:ffi: classes of Foundation and a status query of AVFoundation, called from TypeScript, and calling it.
import { objc } from "lith:ffi";
import { serve } from "lith:http";

/** What goes wrong in `action`. */
function failure(action: () => unknown): string {
  try {
    return "nothing, but " + String(action());
  } catch (e) {
    return e instanceof objc.ObjcError ? `${e.domain} ${e.code}: ${e.message}` : String(e);
  }
}

// ---- Calls

const NSURL = objc.find("NSURL");

const version = objc.find("NSString").staticMethod("localizedNameOfStringEncoding:", { arguments: ["NSUInteger"], return: "NSString" });
console.log("a method of a class, and a string:", version(4));

const createUrl = NSURL.constructorMethod("initWithString:", { arguments: ["NSString"], nullable: true });
const host = NSURL.property("host", "NSString?"), query = NSURL.property("query", "NSString?");
{
  using url = createUrl("https://example.org/a?b=c");
  if (url !== null) console.log("init, a property, and null:", host.get(url), query.get(url), createUrl("http://[") === null);
}

const NSURLRequest = objc.find("NSMutableURLRequest");
const timeout = NSURLRequest.property("timeoutInterval", "NSTimeInterval");
{
  using request = NSURLRequest.constructorMethod("init", { arguments: [] })();
  timeout.set(request, 2.5);
  console.log("a property that is set:", timeout.get(request));
}

const toData = objc.find("NSString").method("dataUsingEncoding:", { arguments: ["NSUInteger"], return: "NSData?" });
console.log("data:", toData(objc.box("NSString", "é"), 4));

const sorted = objc.find("NSArray").method("sortedArrayUsingSelector:", { arguments: ["SEL"], return: "NSArray<NSString>" });
console.log("an array:", sorted(objc.box("NSArray<NSString>", ["pear", "fig"]), "compare:"));
const merge = objc.find("NSDictionary").staticMethod("dictionaryWithObjects:forKeys:", { arguments: ["NSArray", "NSArray<NSString>"], return: "NSDictionary<NSString, NSNumber>" });
const merged = merge([1, 2.5, true], ["one", "more", "yes"]);
console.log("a dictionary:", merged.get("one"), merged.get("more"), merged.get("yes"));

const range = objc.find("NSString").method("rangeOfString:", { arguments: ["NSString"], return: "NSRange" });
console.log("a struct by value:", range(objc.box("NSString", "see the sea"), "the"));
const ofRect = objc.find("NSValue").staticMethod("valueWithRect:", { arguments: ["CGRect"], return: "NSValue" });
const rect = objc.find("NSValue").property("rectValue", "CGRect");
console.log("and a larger one:", rect.get(ofRect({ origin: { x: 1, y: 2 }, size: { width: 3.5, height: 4 } })));

const scan = objc.find("NSScanner").method("scanDouble:", { arguments: [{ out: "double" }], return: "bool" });
const scanner = objc.find("NSScanner").staticMethod("scannerWithString:", { arguments: ["NSString"], return: "NSScanner" });
const found: objc.Cell<number> = { value: undefined };
console.log("a pointer that is written:", scan(scanner("3.25 metres"), found), found.value);

// ---- Errors

const read = objc.find("NSString").staticMethod("stringWithContentsOfFile:encoding:error:", { arguments: ["NSString", "NSUInteger", "NSError**"], return: "NSString?" });
try {
  read("/no/such/file", 4);
} catch (e) {
  if (e instanceof objc.ObjcError) console.log("an NSError:", e.domain, e.code, "because of", e.cause instanceof objc.ObjcError ? `${e.cause.domain} ${e.cause.code}` : e.cause);
}
const at = objc.find("NSArray").method("objectAtIndex:", { arguments: ["NSUInteger"], return: "id" });
console.log("an NSException:", failure(() => at(objc.box("NSArray", []), 3)));
console.log("a wrong declaration:", failure(() => objc.find("NSArray").method("objectAtIndex:", { arguments: ["double"], return: "id" })(objc.box("NSArray", []), 3)));
const closed = objc.box("NSString", "gone");
closed.close();
console.log("a closed object:", failure(() => closed.toString()));

// ---- Objective-C calls back

const sortWith = objc.find("NSArray").method("sortedArrayUsingComparator:", { arguments: [{ block: ["id", "id"], return: "NSInteger" }], return: "NSArray<NSString>" });
const words = objc.box("NSArray<NSString>", ["cherry", "fig", "banana"]);
console.log("a block with a result, on our own thread:", sortWith(words, (a, b) => a.as("NSString").length - b.as("NSString").length));
console.log("a function that throws:", failure(() => sortWith(words, () => { throw new RangeError("these cannot be compared"); })));

// threads of the pool and of a queue call the functions, and wait for them
const NSOperationQueue = objc.find("NSOperationQueue"), newQueue = NSOperationQueue.constructorMethod("init", { arguments: [] });
const addBlock = NSOperationQueue.method("addOperationWithBlock:", { arguments: [{ block: [], return: "void" }], return: "void" });
const waitForAll = NSOperationQueue.method("waitUntilAllOperationsAreFinished", { arguments: [], return: "void", thread: "pool" });
const withBlock = objc.find("NSPredicate").staticMethod("predicateWithBlock:", { arguments: [{ block: ["id?", "id?"], return: "bool" }], return: "NSPredicate" });
const evaluate = objc.find("NSPredicate").method("evaluateWithObject:", { arguments: ["id?"], return: "bool", thread: "pool" });
{
  using isLong = withBlock(text => text !== null && text.as("NSString").length > 3);
  console.log("and from threads of the system:", await Promise.all(["fig", "cherry"].map(async word => await evaluate(isLong, word))));
  using queue = newQueue();
  let ran = 0;
  for (let i = 0; i < 3; i++) addBlock(queue, () => { ran++; });
  await waitForAll(queue);
  console.log("blocks on a queue:", ran);
}

// ---- A delegate: the download of a page that this program serves

const server = await serve({ host: "127.0.0.1", port: 0 }, () => new Response("hello from TypeScript"));
const NSURLSession = objc.find("NSURLSession");
const createSession = NSURLSession.staticMethod("sessionWithConfiguration:delegate:delegateQueue:", { arguments: ["NSURLSessionConfiguration", "id<NSURLSessionDelegate>?", "NSOperationQueue?"], return: "NSURLSession" });
const configuration = objc.find("NSURLSessionConfiguration").staticProperty("ephemeralSessionConfiguration", "NSURLSessionConfiguration");
const dataTask = NSURLSession.method("dataTaskWithURL:", { arguments: ["NSURL"], return: "NSURLSessionDataTask" });
const resume = objc.find("NSURLSessionTask").method("resume", { arguments: [], return: "void" });
const invalidate = NSURLSession.method("finishTasksAndInvalidate", { arguments: [], return: "void" });
{
  const log: string[] = [], done = Promise.withResolvers<void>();
  using delegate = objc.protocol("NSURLSessionDataDelegate").implement({
    "URLSession:dataTask:didReceiveResponse:completionHandler:": {
      arguments: ["NSURLSession", "NSURLSessionDataTask", "NSURLResponse", { block: ["NSInteger"], return: "void" }], return: "void",
      call(_session, _task, response, allow) {
        log.push(`status ${objc.find("NSHTTPURLResponse").property("statusCode", "NSInteger").get(response.as("NSHTTPURLResponse"))}`);
        allow(1);
      },
    },
    "URLSession:dataTask:didReceiveData:": {
      arguments: ["NSURLSession", "NSURLSessionDataTask", "NSData"], return: "void",
      call(_session, _task, data) { log.push(new TextDecoder().decode(data)); },
    },
    "URLSession:task:didCompleteWithError:": {
      arguments: ["NSURLSession", "NSURLSessionTask", "NSError?"], return: "void",
      call(_session, _task, error) { log.push(error === null ? "complete" : String(error)); done.resolve(); },
    },
  }).ref();
  using session = createSession(configuration.get(), delegate.as("id<NSURLSessionDelegate>"), null);
  using url = createUrl(`http://127.0.0.1:${server.port}/`);
  if (url !== null) resume(dataTask(session, url).as("NSURLSessionTask"));
  await done.promise;
  invalidate(session);
  console.log("a delegate:", log.join(", "));
}
await server.close();

// ---- A class of our own

const NSFormatter = objc.find("NSNumberFormatter");
const format = NSFormatter.method("stringFromNumber:", { arguments: ["NSNumber"], return: "NSString?" });
const superFormat = NSFormatter.superMethod("stringFromNumber:", { arguments: ["NSNumber"], return: "NSString?" });
using Loud = NSFormatter.extend({
  methods: {
    "stringFromNumber:": { arguments: ["NSNumber"], return: "NSString?", call(self, n) { return n === 0 ? null : `${superFormat(self, n)}!`; } },
  },
});
{
  using loud = Loud.constructorMethod("init", { arguments: [] })();
  console.log("a class that extends another:", format(loud, 42), format(loud, 0));
}

// ---- Threads

const sleepFor = objc.find("NSThread").staticMethod("sleepForTimeInterval:", { arguments: ["NSTimeInterval"], return: "void", thread: "pool" });
let ticks = 0;
const ticking = setInterval(() => { ticks++; }, 5);
await sleepFor(0.2);
clearInterval(ticking);
// not one, if the call had held it up
console.log("the program went on while the call slept:", ticks > 0);

const isMain = { arguments: [], return: "bool" } as const, NSThread = objc.find("NSThread");
console.log("the main thread:", NSThread.staticMethod("isMainThread", isMain)(), await NSThread.staticMethod("isMainThread", { ...isMain, thread: "main" })());

// ---- A framework that is no part of Foundation. This asks nobody for anything.

objc.load("AVFoundation");
const authorization = objc.find("AVCaptureDevice").staticMethod("authorizationStatusForMediaType:", { arguments: ["NSString"], return: "NSInteger" });
const answers = ["not determined", "restricted", "denied", "authorized"];
// which of them it is depends on the computer
console.log("may this program use the camera:", answers[Number(authorization(objc.constant("AVMediaTypeVideo", "NSString")))] !== undefined);
