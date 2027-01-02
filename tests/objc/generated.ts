// The classes that `lith bindgen objc --ffi` wrote for NSXMLParser and its delegate (xml.gen.ts), as a program uses them.
import { objc } from "lith:ffi";
import { NSXMLParser, NSXMLParserResolveExternalEntitiesNever, implementNSXMLParserDelegate } from "./xml.gen.js";

function parse(xml: string): string[] {
  const said: string[] = [];
  using parser = NSXMLParser.initWithData(new TextEncoder().encode(xml));
  using delegate = implementNSXMLParserDelegate({
    parserDidStartDocument(p) { said.push(`start at line ${p.lineNumber}, the same parser: ${p.isSame(parser)}`); },
    parserDidStartElementNamespaceURIQualifiedNameAttributes(_p, name, namespace, _qualified, attributes) { said.push(`<${name}> ${namespace} ${[...attributes].join(" ")}`); },
    parserFoundCharacters(_p, text) { said.push(text); },
    parserParseErrorOccurred(_p, error) { said.push(`${error.domain} ${error.code}`); },
  });
  parser.delegate = delegate;
  parser.externalEntityResolvingPolicy = NSXMLParserResolveExternalEntitiesNever;
  said.push(String(parser.parse()), parser.parserError instanceof objc.ObjcError ? "an error" : "no error");
  // it does not hold its delegate
  parser.delegate = null;
  return said;
}
console.log(parse(`<a b="c">text<d/></a>`));
console.log(parse("<a>"));
console.log(NSXMLParser.initWithContentsOfURL(objc.find("NSURL").constructorMethod("initFileURLWithPath:", { arguments: ["NSString"] })("/no/such/file"))?.parse());
