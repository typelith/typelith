// Ported to the Typelith TypeScript subset from are-we-fast-yet (benchmarks/JavaScript),
// commit 74306fec151070fd07157cefeacf19e7e0bcdc89 (havlak.js + benchmark.js + Vector, Set,
// IdentitySet, Dictionary, IdentityDictionary from som.js, only the methods this benchmark
// uses). Algorithm unchanged; types added (non-null assertions on lookups the untyped
// original dereferences directly). Other changes:
//   - the constructor function `BasicBlockEdge` (called with `new`) is written as a class;
//   - fields the original creates lazily are declared and initialised in the constructor
//     (`SimpleLoop.counter` = 0; `UnionFindNode` fields, set again by `initNode`; the
//     `HavlakLoopFinder` arrays start as `[]` instead of `null`);
//   - `new Array(n)` (holes) is replaced by arrays of nulls / zeros / empty strings, and
//     Vector's `storage.length = n` growth by pushing nulls (arrays are dense in the subset);
//     every slot the algorithm reads is written first, so no result changes;
//   - `process.stdout.write` with template strings is replaced by `console.log` with explicit
//     `String(...)` conversions, and the harness by a fixed iteration count that prints the
//     verification result.
// See tests/trace/third_party/NOTICE.md.
//
// Adapted based on SOM and Java benchmark.
//  Copyright 2011 Google Inc.
//
//      Licensed under the Apache License, Version 2.0 (the "License");
//  you may not use this file except in compliance with the License.
//      You may obtain a copy of the License at
//
//  http://www.apache.org/licenses/LICENSE-2.0
//
//  Unless required by applicable law or agreed to in writing, software
//  distributed under the License is distributed on an "AS IS" BASIS,
//      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
//      See the License for the specific language governing permissions and
//          limitations under the License.

class Benchmark<R> {
  innerBenchmarkLoop(innerIterations: number): boolean {
    for (let i = 0; i < innerIterations; i += 1) {
      if (!this.verifyResult(this.benchmark(), innerIterations)) {
        return false;
      }
    }
    return true;
  }

  benchmark(): R {
    throw new Error("subclass responsibility");
  }

  verifyResult(result: R, innerIterations: number): boolean {
    throw new Error("subclass responsibility");
  }
}

// ---- som.js (subset used by this benchmark) ----

const INITIAL_SIZE = 10;
const INITIAL_CAPACITY = 16;

function nullArray<T>(n: number): (T | null)[] {
  const a: (T | null)[] = [];
  for (let i = 0; i < n; i += 1) {
    a.push(null);
  }
  return a;
}

function grownCopy<T>(storage: (T | null)[], newLength: number): (T | null)[] {
  const a = storage.slice();
  while (a.length < newLength) {
    a.push(null);
  }
  return a;
}

function filledArray<T>(n: number, v: T): T[] {
  const a: T[] = [];
  for (let i = 0; i < n; i += 1) {
    a.push(v);
  }
  return a;
}

class Vector<T> {
  storage: (T | null)[] | null;
  firstIdx: number;
  lastIdx: number;
  constructor(size?: number) {
    this.storage = size === undefined || size === 0 ? null : nullArray<T>(size);
    this.firstIdx = 0;
    this.lastIdx = 0;
  }

  at(idx: number): T | null {
    if (this.storage === null || idx >= this.storage.length) {
      return null;
    }
    return this.storage[idx] ?? null;
  }

  atPut(idx: number, val: T): void {
    if (this.storage === null) {
      this.storage = nullArray<T>(Math.max(idx + 1, INITIAL_SIZE));
    } else if (idx >= this.storage.length) {
      let newLength = this.storage.length;
      while (newLength <= idx) {
        newLength *= 2;
      }
      this.storage = grownCopy(this.storage, newLength);
    }
    this.storage[idx] = val;
    if (this.lastIdx < idx + 1) {
      this.lastIdx = idx + 1;
    }
  }

  append(elem: T): void {
    if (this.storage === null) {
      this.storage = nullArray<T>(INITIAL_SIZE);
    } else if (this.lastIdx >= this.storage.length) {
      // Copy storage to comply with rules, but don't extend storage
      const newLength = this.storage.length * 2;
      this.storage = grownCopy(this.storage, newLength);
    }

    this.storage[this.lastIdx] = elem;
    this.lastIdx += 1;
  }

  isEmpty(): boolean {
    return this.lastIdx === this.firstIdx;
  }

  forEach(fn: (e: T) => void): void {
    for (let i = this.firstIdx; i < this.lastIdx; i += 1) {
      fn(this.storage![i]!);
    }
  }

  hasSome(fn: (e: T) => boolean): boolean {
    for (let i = this.firstIdx; i < this.lastIdx; i += 1) {
      if (fn(this.storage![i]!)) {
        return true;
      }
    }
    return false;
  }

  removeFirst(): T | null {
    if (this.isEmpty()) {
      return null;
    }
    this.firstIdx += 1;
    return this.storage![this.firstIdx - 1] ?? null;
  }

  removeAll(): void {
    this.firstIdx = 0;
    this.lastIdx = 0;
    if (this.storage !== null) {
      this.storage = nullArray<T>(this.storage.length);
    }
  }

  size(): number {
    return this.lastIdx - this.firstIdx;
  }
}

class Set<T> {
  items: Vector<T>;
  constructor(size?: number) {
    this.items = new Vector<T>(size === undefined ? INITIAL_SIZE : size);
  }

  size(): number {
    return this.items.size();
  }

  forEach(fn: (e: T) => void): void {
    this.items.forEach(fn);
  }

  hasSome(fn: (e: T) => boolean): boolean {
    return this.items.hasSome(fn);
  }

  add(obj: T): void {
    if (!this.contains(obj)) {
      this.items.append(obj);
    }
  }

  contains(obj: T): boolean {
    return this.hasSome((e) => e === obj);
  }

  removeAll(): void {
    this.items.removeAll();
  }
}

class IdentitySet<T> extends Set<T> {
  constructor(size?: number) {
    super(size === undefined ? INITIAL_SIZE : size);
  }

  override contains(obj: T): boolean {
    return this.hasSome((e) => e === obj);
  }
}

interface CustomHash {
  customHash(): number;
}

class DictEntry<K, V> {
  hash: number;
  key: K;
  value: V;
  next: DictEntry<K, V> | null;
  constructor(hash: number, key: K, value: V, next: DictEntry<K, V> | null) {
    this.hash = hash;
    this.key = key;
    this.value = value;
    this.next = next;
  }

  match(hash: number, key: K): boolean {
    return this.hash === hash && key === this.key;
  }
}

function hashFn<K extends CustomHash>(key: K | null): number {
  if (!key) {
    return 0;
  }
  const hash = key.customHash();
  return hash ^ (hash >>> 16);
}

class Dictionary<K extends CustomHash, V> {
  buckets: (DictEntry<K, V> | null)[];
  size_: number;
  constructor(size?: number) {
    this.buckets = nullArray<DictEntry<K, V>>(size === undefined ? INITIAL_CAPACITY : size);
    this.size_ = 0;
  }

  size(): number {
    return this.size_;
  }

  isEmpty(): boolean {
    return this.size_ === 0;
  }

  getBucketIdx(hash: number): number {
    return (this.buckets.length - 1) & hash;
  }

  getBucket(hash: number): DictEntry<K, V> | null {
    return this.buckets[this.getBucketIdx(hash)] ?? null;
  }

  at(key: K): V | null {
    const hash_ = hashFn(key);
    let e = this.getBucket(hash_);

    while (e) {
      if (e.match(hash_, key)) {
        return e.value;
      }
      e = e.next;
    }
    return null;
  }

  atPut(key: K, value: V): void {
    const hash_ = hashFn(key);
    const i = this.getBucketIdx(hash_);
    const current = this.buckets[i];

    if (!current) {
      this.buckets[i] = this.newEntry(key, value, hash_);
      this.size_ += 1;
    } else {
      this.insertBucketEntry(key, value, hash_, current);
    }

    if (this.size_ > this.buckets.length) {
      this.resize();
    }
  }

  newEntry(key: K, value: V, hash: number): DictEntry<K, V> {
    return new DictEntry<K, V>(hash, key, value, null);
  }

  insertBucketEntry(key: K, value: V, hash: number, head: DictEntry<K, V>): void {
    let current = head;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (current.match(hash, key)) {
        current.value = value;
        return;
      }
      if (!current.next) {
        this.size_ += 1;
        current.next = this.newEntry(key, value, hash);
        return;
      }
      current = current.next;
    }
  }

  resize(): void {
    const oldStorage = this.buckets;
    this.buckets = nullArray<DictEntry<K, V>>(oldStorage.length * 2);
    this.transferEntries(oldStorage);
  }

  transferEntries(oldStorage: (DictEntry<K, V> | null)[]): void {
    for (let i = 0; i < oldStorage.length; i += 1) {
      const current = oldStorage[i];
      if (current) {
        oldStorage[i] = null;

        if (!current.next) {
          this.buckets[current.hash & (this.buckets.length - 1)] = current;
        } else {
          this.splitBucket(oldStorage, i, current);
        }
      }
    }
  }

  splitBucket(oldStorage: (DictEntry<K, V> | null)[], i: number, head: DictEntry<K, V>): void {
    let loHead: DictEntry<K, V> | null = null;
    let loTail: DictEntry<K, V> | null = null;
    let hiHead: DictEntry<K, V> | null = null;
    let hiTail: DictEntry<K, V> | null = null;
    let current: DictEntry<K, V> | null = head;

    while (current) {
      if ((current.hash & oldStorage.length) === 0) {
        if (!loTail) {
          loHead = current;
        } else {
          loTail.next = current;
        }
        loTail = current;
      } else {
        if (!hiTail) {
          hiHead = current;
        } else {
          hiTail.next = current;
        }
        hiTail = current;
      }
      current = current.next;
    }

    if (loTail) {
      loTail.next = null;
      this.buckets[i] = loHead;
    }
    if (hiTail) {
      hiTail.next = null;
      this.buckets[i + oldStorage.length] = hiHead;
    }
  }

  removeAll(): void {
    this.buckets = nullArray<DictEntry<K, V>>(this.buckets.length);
    this.size_ = 0;
  }
}

class DictIdEntry<K, V> extends DictEntry<K, V> {
  override match(hash: number, key: K): boolean {
    return this.hash === hash && this.key === key;
  }
}

class IdentityDictionary<K extends CustomHash, V> extends Dictionary<K, V> {
  constructor(size?: number) {
    super(size === undefined ? INITIAL_CAPACITY : size);
  }

  override newEntry(key: K, value: V, hash: number): DictEntry<K, V> {
    return new DictIdEntry<K, V>(hash, key, value, null);
  }
}

// ---- havlak.js ----

class BasicBlock {
  name: number;
  inEdges: Vector<BasicBlock>;
  outEdges: Vector<BasicBlock>;
  constructor(name: number) {
    this.name = name;
    this.inEdges = new Vector<BasicBlock>(2);
    this.outEdges = new Vector<BasicBlock>(2);
  }

  getInEdges(): Vector<BasicBlock> {
    return this.inEdges;
  }

  getOutEdges(): Vector<BasicBlock> {
    return this.outEdges;
  }

  getNumPred(): number {
    return this.inEdges.size();
  }

  addOutEdge(to: BasicBlock): void {
    return this.outEdges.append(to);
  }

  addInEdge(from: BasicBlock): void {
    return this.inEdges.append(from);
  }

  customHash(): number {
    return this.name;
  }
}

class BasicBlockEdge {
  from: BasicBlock;
  to: BasicBlock;
  constructor(cfg: ControlFlowGraph, fromName: number, toName: number) {
    this.from = cfg.createNode(fromName);
    this.to = cfg.createNode(toName);

    this.from.addOutEdge(this.to);
    this.to.addInEdge(this.from);

    cfg.addEdge(this);
  }
}

class ControlFlowGraph {
  startNode: BasicBlock | null;
  basicBlockMap: Vector<BasicBlock>;
  edgeList: Vector<BasicBlockEdge>;
  constructor() {
    this.startNode = null;
    this.basicBlockMap = new Vector<BasicBlock>();
    this.edgeList = new Vector<BasicBlockEdge>();
  }

  createNode(name: number): BasicBlock {
    let node: BasicBlock;
    if (this.basicBlockMap.at(name)) {
      node = this.basicBlockMap.at(name)!;
    } else {
      node = new BasicBlock(name);
      this.basicBlockMap.atPut(name, node);
    }

    if (this.getNumNodes() === 1) {
      this.startNode = node;
    }
    return node;
  }

  addEdge(edge: BasicBlockEdge): void {
    this.edgeList.append(edge);
  }

  getNumNodes(): number {
    return this.basicBlockMap.size();
  }

  getStartBasicBlock(): BasicBlock | null {
    return this.startNode;
  }

  getBasicBlocks(): Vector<BasicBlock> {
    return this.basicBlockMap;
  }
}

class SimpleLoop {
  isReducible: boolean;
  parent: SimpleLoop | null;
  isRoot_: boolean;
  nestingLevel: number;
  depthLevel: number;
  basicBlocks: IdentitySet<BasicBlock>;
  children: IdentitySet<SimpleLoop>;
  header: BasicBlock | null;
  counter: number;
  constructor(bb: BasicBlock | null, isReducible: boolean) {
    this.isReducible = isReducible;
    this.parent = null;
    this.isRoot_ = false;
    this.nestingLevel = 0;
    this.depthLevel = 0;
    this.basicBlocks = new IdentitySet<BasicBlock>();
    this.children = new IdentitySet<SimpleLoop>();
    this.counter = 0;

    if (bb) {
      this.basicBlocks.add(bb);
    }
    this.header = bb;
  }

  addNode(bb: BasicBlock): void {
    this.basicBlocks.add(bb);
  }

  addChildLoop(loop: SimpleLoop): void {
    this.children.add(loop);
  }

  // Getters/Setters
  getChildren(): IdentitySet<SimpleLoop> {
    return this.children;
  }

  getParent(): SimpleLoop | null {
    return this.parent;
  }

  getNestingLevel(): number {
    return this.nestingLevel;
  }

  isRoot(): boolean {
    return this.isRoot_;
  }

  setParent(parent: SimpleLoop): void {
    this.parent = parent;
    this.parent.addChildLoop(this);
  }

  setIsRoot(): void {
    this.isRoot_ = true;
  }

  setCounter(value: number): void {
    this.counter = value;
  }

  setNestingLevel(level: number): void {
    this.nestingLevel = level;
    if (level === 0) {
      this.setIsRoot();
    }
  }

  setDepthLevel(level: number): void {
    this.depthLevel = level;
  }
}

class LoopStructureGraph {
  loopCounter: number;
  loops: Vector<SimpleLoop>;
  root: SimpleLoop;
  constructor() {
    this.loopCounter = 0;
    this.loops = new Vector<SimpleLoop>();
    this.root = new SimpleLoop(null, true);
    this.root.setNestingLevel(0);
    this.root.setCounter(this.loopCounter);
    this.loopCounter += 1;
    this.loops.append(this.root);
  }

  createNewLoop(bb: BasicBlock | null, isReducible: boolean): SimpleLoop {
    const loop = new SimpleLoop(bb, isReducible);
    loop.setCounter(this.loopCounter);
    this.loopCounter += 1;
    this.loops.append(loop);
    return loop;
  }

  calculateNestingLevel(): void {
    // link up all 1st level loops to artificial root node.
    this.loops.forEach((liter) => {
      if (!liter.isRoot()) {
        if (!liter.getParent()) {
          liter.setParent(this.root);
        }
      }
    });

    // recursively traverse the tree and assign levels.
    this.calculateNestingLevelRec(this.root, 0);
  }

  calculateNestingLevelRec(loop: SimpleLoop, depth: number): void {
    loop.setDepthLevel(depth);
    loop.getChildren().forEach((liter) => {
      this.calculateNestingLevelRec(liter, depth + 1);

      loop.setNestingLevel(
        Math.max(
          loop.getNestingLevel(),
          1 + liter.getNestingLevel()
        )
      );
    });
  }

  getNumLoops(): number {
    return this.loops.size();
  }
}

class UnionFindNode {
  parent: UnionFindNode;
  bb: BasicBlock | null;
  dfsNumber: number;
  loop: SimpleLoop | null;
  constructor() {
    this.parent = this;
    this.bb = null;
    this.dfsNumber = 0;
    this.loop = null;
  }

  // Initialize this node.
  initNode(bb: BasicBlock, dfsNumber: number): void {
    this.parent = this;
    this.bb = bb;
    this.dfsNumber = dfsNumber;
    this.loop = null;
  }

  // Union/Find Algorithm - The find routine.
  //
  // Implemented with Path Compression (inner loops are only
  // visited and collapsed once, however, deep nests would still
  // result in significant traversals).
  //
  findSet(): UnionFindNode {
    const nodeList = new Vector<UnionFindNode>();
    let node: UnionFindNode = this;

    while (node !== node.parent) {
      if (node.parent !== node.parent.parent) {
        nodeList.append(node);
      }
      node = node.parent;
    }

    // Path Compression, all nodes' parents point to the 1st level parent.
    nodeList.forEach((iter) => iter.union(this.parent));
    return node;
  }

  // Union/Find Algorithm - The union routine.
  //
  // Trivial. Assigning parent pointer is enough,
  // we rely on path compression.
  //
  union(basicBlock: UnionFindNode): void {
    this.parent = basicBlock;
  }

  // Getters/Setters
  //
  getBb(): BasicBlock | null {
    return this.bb;
  }

  getLoop(): SimpleLoop | null {
    return this.loop;
  }

  getDfsNumber(): number {
    return this.dfsNumber;
  }

  setLoop(loop: SimpleLoop): void {
    this.loop = loop;
  }
}

const UNVISITED = 2147483647; // Marker for uninitialized nodes.
const MAXNONBACKPREDS = (32 * 1024); // Safeguard against pathological algorithm behavior.

class HavlakLoopFinder {
  nonBackPreds: Vector<Set<number>>;
  backPreds: Vector<Vector<number>>;
  number: IdentityDictionary<BasicBlock, number>;
  maxSize: number;
  header: number[];
  type: string[];
  last: number[];
  nodes: (UnionFindNode | null)[];
  cfg: ControlFlowGraph;
  lsg: LoopStructureGraph;
  constructor(cfg: ControlFlowGraph, lsg: LoopStructureGraph) {
    this.nonBackPreds = new Vector<Set<number>>();
    this.backPreds = new Vector<Vector<number>>();
    this.number = new IdentityDictionary<BasicBlock, number>();
    this.maxSize = 0;

    this.header = [];
    this.type = [];
    this.last = [];
    this.nodes = [];

    this.cfg = cfg;
    this.lsg = lsg;
  }

  // As described in the paper, determine whether a node 'w' is a
  // "true" ancestor for node 'v'.
  //
  // Dominance can be tested quickly using a pre-order trick
  // for depth-first spanning trees. This is why DFS is the first
  // thing we run below.
  isAncestor(w: number, v: number): boolean {
    return w <= v && v <= this.last[w]!;
  }

  // DFS - Depth-First-Search
  //
  // DESCRIPTION:
  // Simple depth first traversal along out edges with node numbering.
  doDFS(currentNode: BasicBlock, current: number): number {
    this.nodes[current]!.initNode(currentNode, current);
    this.number.atPut(currentNode, current);

    let lastId = current;
    const outerBlocks = currentNode.getOutEdges();

    for (let i = 0; i < outerBlocks.size(); i += 1) {
      const target = outerBlocks.at(i)!;
      if (this.number.at(target) === UNVISITED) {
        lastId = this.doDFS(target, lastId + 1);
      }
    }

    this.last[current] = lastId;
    return lastId;
  }

  initAllNodes(): void {
    // Step a:
    //   - initialize all nodes as unvisited.
    //   - depth-first traversal and numbering.
    //   - unreached BB's are marked as dead.
    this.cfg.getBasicBlocks().forEach(
      (bb) => { this.number.atPut(bb, UNVISITED); }
    );

    this.doDFS(this.cfg.getStartBasicBlock()!, 0);
  }

  identifyEdges(size: number): void {
    // Step b:
    //   - iterate over all nodes.
    //
    //   A backedge comes from a descendant in the DFS tree, and non-backedges
    //   from non-descendants (following Tarjan).
    //
    //   - check incoming edges 'v' and add them to either
    //     - the list of backedges (backPreds) or
    //     - the list of non-backedges (nonBackPreds)
    for (let w = 0; w < size; w += 1) {
      this.header[w] = 0;
      this.type[w] = "BB_NONHEADER";

      const nodeW = this.nodes[w]!.getBb();
      if (!nodeW) {
        this.type[w] = "BB_DEAD";
      } else {
        this.processEdges(nodeW, w);
      }
    }
  }

  processEdges(nodeW: BasicBlock, w: number): void {
    if (nodeW.getNumPred() > 0) {
      nodeW.getInEdges().forEach((nodeV) => {
        const v = this.number.at(nodeV)!;
        if (v !== UNVISITED) {
          if (this.isAncestor(w, v)) {
            this.backPreds.at(w)!.append(v);
          } else {
            this.nonBackPreds.at(w)!.add(v);
          }
        }
      });
    }
  }

  // Find loops and build loop forest using Havlak's algorithm, which
  // is derived from Tarjan. Variable names and step numbering has
  // been chosen to be identical to the nomenclature in Havlak's
  // paper (which, in turn, is similar to the one used by Tarjan).
  findLoops(): void {
    if (!this.cfg.getStartBasicBlock()) {
      return;
    }

    const size = this.cfg.getNumNodes();

    this.nonBackPreds.removeAll();
    this.backPreds.removeAll();
    this.number.removeAll();
    if (size > this.maxSize) {
      this.header = filledArray(size, 0);
      this.type = filledArray(size, "");
      this.last = filledArray(size, 0);
      this.nodes = nullArray<UnionFindNode>(size);
      this.maxSize = size;
    }

    for (let i = 0; i < size; i += 1) {
      this.nonBackPreds.append(new Set<number>());
      this.backPreds.append(new Vector<number>());
      this.nodes[i] = new UnionFindNode();
    }

    this.initAllNodes();
    this.identifyEdges(size);

    // Start node is root of all other loops.
    this.header[0] = 0;

    // Step c:
    //
    // The outer loop, unchanged from Tarjan. It does nothing except
    // for those nodes which are the destinations of backedges.
    // For a header node w, we chase backward from the sources of the
    // backedges adding nodes to the set P, representing the body of
    // the loop headed by w.
    //
    // By running through the nodes in reverse of the DFST preorder,
    // we ensure that inner loop headers will be processed before the
    // headers for surrounding loops.
    //
    for (let w = size - 1; w >= 0; w -= 1) {
      // this is 'P' in Havlak's paper
      const nodePool = new Vector<UnionFindNode>();

      const nodeW = this.nodes[w]!.getBb();
      if (nodeW) {
        this.stepD(w, nodePool);

        // Copy nodePool to workList.
        const workList = new Vector<UnionFindNode>();
        nodePool.forEach((niter) => workList.append(niter));

        if (nodePool.size() !== 0) {
          this.type[w] = "BB_REDUCIBLE";
        }

        // work the list...
        while (!workList.isEmpty()) {
          const x = workList.removeFirst()!;

          // Step e:
          //
          // Step e represents the main difference from Tarjan's method.
          // Chasing upwards from the sources of a node w's backedges. If
          // there is a node y' that is not a descendant of w, w is marked
          // the header of an irreducible loop, there is another entry
          // into this loop that avoids w.

          // The algorithm has degenerated. Break and
          // return in this case.
          const nonBackSize = this.nonBackPreds.at(x.getDfsNumber())!.size();
          if (nonBackSize > MAXNONBACKPREDS) {
            return;
          }
          this.stepEProcessNonBackPreds(w, nodePool, workList, x);
        }

        // Collapse/Unionize nodes in a SCC to a single node
        // For every SCC found, create a loop descriptor and link it in.
        //
        if ((nodePool.size() > 0) || (this.type[w] === "BB_SELF")) {
          const loop = this.lsg.createNewLoop(nodeW, this.type[w] !== "BB_IRREDUCIBLE");
          this.setLoopAttributes(w, nodePool, loop);
        }
      }
    } // Step c
  } // findLoops

  stepEProcessNonBackPreds(w: number, nodePool: Vector<UnionFindNode>, workList: Vector<UnionFindNode>,
    x: UnionFindNode): void {
    this.nonBackPreds.at(x.getDfsNumber())!.forEach((iter) => {
      const y = this.nodes[iter]!;
      const ydash = y.findSet();

      if (!this.isAncestor(w, ydash.getDfsNumber())) {
        this.type[w] = "BB_IRREDUCIBLE";
        this.nonBackPreds.at(w)!.add(ydash.getDfsNumber());
      } else if (ydash.getDfsNumber() !== w) {
        if (!nodePool.hasSome((e) => e === ydash)) {
          workList.append(ydash);
          nodePool.append(ydash);
        }
      }
    });
  }

  setLoopAttributes(w: number, nodePool: Vector<UnionFindNode>, loop: SimpleLoop): void {
    // At this point, one can set attributes to the loop, such as:
    //
    // the bottom node:
    //    iter  = backPreds[w].begin();
    //    loop bottom is: nodes[iter].node);
    //
    // the number of backedges:
    //    backPreds[w].size()
    //
    // whether this loop is reducible:
    //    type[w] != BasicBlockClass.BB_IRREDUCIBLE
    //
    this.nodes[w]!.setLoop(loop);

    nodePool.forEach((node) => {
      // Add nodes to loop descriptor.
      this.header[node.getDfsNumber()] = w;
      node.union(this.nodes[w]!);

      // Nested loops are not added, but linked together.
      if (node.getLoop()) {
        node.getLoop()!.setParent(loop);
      } else {
        loop.addNode(node.getBb()!);
      }
    });
  }

  stepD(w: number, nodePool: Vector<UnionFindNode>): void {
    this.backPreds.at(w)!.forEach((v) => {
      if (v !== w) {
        nodePool.append(this.nodes[v]!.findSet());
      } else {
        this.type[w] = "BB_SELF";
      }
    });
  }
}

class LoopTesterApp {
  cfg: ControlFlowGraph;
  lsg: LoopStructureGraph;
  constructor() {
    this.cfg = new ControlFlowGraph();
    this.lsg = new LoopStructureGraph();
    this.cfg.createNode(0);
  }

  // Create 4 basic blocks, corresponding to and if/then/else clause
  // with a CFG that looks like a diamond
  buildDiamond(start: number): number {
    const bb0 = start;
    new BasicBlockEdge(this.cfg, bb0, bb0 + 1);
    new BasicBlockEdge(this.cfg, bb0, bb0 + 2);
    new BasicBlockEdge(this.cfg, bb0 + 1, bb0 + 3);
    new BasicBlockEdge(this.cfg, bb0 + 2, bb0 + 3);

    return bb0 + 3;
  }

  // Connect two existing nodes
  buildConnect(start: number, end: number): void {
    new BasicBlockEdge(this.cfg, start, end);
  }

  // Form a straight connected sequence of n basic blocks
  buildStraight(start: number, n: number): number {
    for (let i = 0; i < n; i += 1) {
      this.buildConnect(start + i, start + i + 1);
    }
    return start + n;
  }

  // Construct a simple loop with two diamonds in it
  buildBaseLoop(from: number): number {
    const header = this.buildStraight(from, 1);
    const diamond1 = this.buildDiamond(header);
    const d11 = this.buildStraight(diamond1, 1);
    const diamond2 = this.buildDiamond(d11);

    let footer = this.buildStraight(diamond2, 1);
    this.buildConnect(diamond2, d11);
    this.buildConnect(diamond1, header);

    this.buildConnect(footer, from);
    footer = this.buildStraight(footer, 1);
    return footer;
  }

  main(numDummyLoops: number, findLoopIterations: number, parLoops: number, pparLoops: number,
    ppparLoops: number): number[] {
    this.constructSimpleCFG();
    this.addDummyLoops(numDummyLoops);
    this.constructCFG(parLoops, pparLoops, ppparLoops);

    // Performing Loop Recognition, 1 Iteration, then findLoopIteration
    this.findLoops(this.lsg);
    for (let i = 0; i < findLoopIterations; i += 1) {
      this.findLoops(new LoopStructureGraph());
    }

    this.lsg.calculateNestingLevel();
    return [this.lsg.getNumLoops(), this.cfg.getNumNodes()];
  }

  constructCFG(parLoops: number, pparLoops: number, ppparLoops: number): void {
    let n = 2;

    for (let parlooptrees = 0; parlooptrees < parLoops; parlooptrees += 1) {
      this.cfg.createNode(n + 1);
      this.buildConnect(2, n + 1);
      n += 1;

      for (let i = 0; i < pparLoops; i += 1) {
        const top = n;
        n = this.buildStraight(n, 1);
        for (let j = 0; j < ppparLoops; j += 1) {
          n = this.buildBaseLoop(n);
        }
        const bottom = this.buildStraight(n, 1);
        this.buildConnect(n, top);
        n = bottom;
      }
      this.buildConnect(n, 1);
    }
  }

  addDummyLoops(numDummyLoops: number): void {
    for (let dummyloop = 0; dummyloop < numDummyLoops; dummyloop += 1) {
      this.findLoops(this.lsg);
    }
  }

  findLoops(loopStructure: LoopStructureGraph): void {
    const finder = new HavlakLoopFinder(this.cfg, loopStructure);
    finder.findLoops();
  }

  constructSimpleCFG(): void {
    this.cfg.createNode(0);
    this.buildBaseLoop(0);
    this.cfg.createNode(1);
    new BasicBlockEdge(this.cfg, 0, 2);
  }
}

class Havlak extends Benchmark<number[]> {
  override innerBenchmarkLoop(innerIterations: number): boolean {
    return this.verifyResult(
      (new LoopTesterApp()).main(
        innerIterations,
        50,
        10 /* was 100 */,
        10,
        5
      ),
      innerIterations
    );
  }

  override verifyResult(result: number[], innerIterations: number): boolean {
    if (innerIterations === 15000) { return result[0] === 46602 && result[1] === 5213; }
    if (innerIterations === 1500) { return result[0] === 6102 && result[1] === 5213; }
    if (innerIterations === 150) { return result[0] === 2052 && result[1] === 5213; }
    if (innerIterations === 15) { return result[0] === 1647 && result[1] === 5213; }
    if (innerIterations === 1) { return result[0] === 1605 && result[1] === 5213; }

    console.log("No verification result for " + String(innerIterations) + " found");
    console.log("Result is: " + String(result[0]) + ", " + String(result[1]));
    return false;
  }
}

const bench = new Havlak();
console.log("Havlak", bench.innerBenchmarkLoop(1));
