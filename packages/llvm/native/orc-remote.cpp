// The driver's use of JITLink, always into one reservation: that of the running program, whose addresses the child gives before it publishes
// anything (hot patches), or one of this process (macro programs). Working memory of a patch belongs to the driver's LinkGraph.
#include "llvm/ExecutionEngine/JITLink/EHFrameSupport.h"
#include "llvm/ExecutionEngine/JITLink/JITLink.h"
#include "llvm/ADT/StringMap.h"
#include "llvm/ExecutionEngine/Orc/LLJIT.h"
#include "llvm/ExecutionEngine/Orc/MapperJITLinkMemoryManager.h"
#include "llvm/ExecutionEngine/Orc/ObjectLinkingLayer.h"
#include "llvm/ExecutionEngine/Orc/ObjectFileInterface.h"
#include "llvm/ExecutionEngine/Orc/ObjectTransformLayer.h"
#include "llvm/Support/Process.h"
#include "llvm/Support/TargetSelect.h"
#include <cstddef>
#include <cstring>
#include <vector>

using namespace llvm;
using namespace llvm::orc;

namespace {
struct Segment {
  uint64_t address, size, protection;
  std::vector<char> bytes;
};
struct EHFrameRange {
  uint64_t address, size;
};
struct Batch {
  uint64_t next = 0, end = 0;
  unsigned page, ehFlag;
  bool open = false;
  std::vector<Segment> segments;
  std::vector<EHFrameRange> ehFrames;
  StringMap<uint64_t> absolute;
  std::unique_ptr<LLJIT> jit;
  std::string error;
  /** Why the objects of a local program could not be linked: a lookup only says which symbols are missing for it. */
  std::string reasons;
  Batch(unsigned page, unsigned ehFlag) : page(page), ehFlag(ehFlag) {}
  const char *fail(Error err) {
    error = toString(std::move(err));
    return error.c_str();
  }
};

// Captures each object's relocated .eh_frame / __eh_frame range so the executor
// can register it with __register_frame without needing remote AllocActions.
class EHFrameCapturePlugin final : public LinkGraphLinkingLayer::Plugin {
  Batch &batch;
public:
  explicit EHFrameCapturePlugin(Batch &b) : batch(b) {}
  void modifyPassConfig(MaterializationResponsibility &,
                        jitlink::LinkGraph &G,
                        jitlink::PassConfiguration &Config) override {
    if (G.getTargetTriple().isOSBinFormatCOFF()) {
      // With an inactive platform COFF JITLink has ImageBase=0, so .pdata/.xdata
      // IMAGE_REL_AMD64_ADDR32NB fixups overflow 32 bits for high-address arenas.
      Config.PrePrunePasses.push_back([](jitlink::LinkGraph &G) -> Error {
        for (const char *Name : {".pdata", ".xdata"})
          if (auto *Sec = G.findSectionByName(Name)) G.removeSection(*Sec);
        return Error::success();
      });
    }
    // Append a 4-byte zero terminator block at the end of .eh_frame / __eh_frame
    // (same mechanism as LLVM's EHFrameNullTerminator) so GNU libgcc's
    // __register_frame stops strictly within the section.
    Config.PostPrunePasses.push_back([](jitlink::LinkGraph &G) -> Error {
      static const char NullTerminator[4] = {0, 0, 0, 0};
      if (auto *Sec = jitlink::getEHFrameSection(G)) {
        // Share the constants' allocation group. JITLink lays out one page
        // range per (protection, lifetime), before resolving relocations.
        Sec->setMemProt(MemProt::Read);
        Sec->setMemLifetime(MemLifetime::Standard);
        if (!Sec->blocks().empty()) {
          jitlink::SectionRange SR(*Sec);
          G.createContentBlock(*Sec, ArrayRef<char>(NullTerminator, 4),
                               SR.getEnd(), 1, 0);
        }
      }
      return Error::success();
    });
    Config.PostAllocationPasses.push_back([this](jitlink::LinkGraph &G) -> Error {
      if (auto *Sec = jitlink::getEHFrameSection(G)) {
        jitlink::SectionRange SR(*Sec);
        if (!SR.empty())
          batch.ehFrames.push_back({SR.getStart().getValue(), SR.getSize()});
      }
      return Error::success();
    });
  }
  Error notifyFailed(MaterializationResponsibility &) override {
    return Error::success();
  }
  Error notifyRemovingResources(JITDylib &, ResourceKey) override {
    return Error::success();
  }
  void notifyTransferringResources(JITDylib &, ResourceKey, ResourceKey) override {}
};

class RemoteMapper final : public MemoryMapper {
  Batch &batch;
public:
  explicit RemoteMapper(Batch &b) : batch(b) {}
  unsigned getPageSize() override { return batch.page; }
  void reserve(size_t size, OnReservedFunction done) override {
    if (!batch.open || size > batch.end - batch.next)
      return done(createStringError("remote reservation too small"));
    ExecutorAddr base(batch.next);
    batch.next += size;
    done(ExecutorAddrRange(base, size));
  }
  char *prepare(jitlink::LinkGraph &graph, ExecutorAddr, size_t size) override {
    return graph.allocateBuffer(size).data();
  }
  void initialize(AllocInfo &info, OnInitializedFunction done) override {
    if (!info.Actions.empty())
      return done(createStringError("unsupported JIT allocation action"));
    for (auto &seg : info.Segments) {
      Segment s{info.MappingBase.getValue() + seg.Offset,
                seg.ContentSize + seg.ZeroFillSize,
                static_cast<uint64_t>(seg.AG.getMemProt()), {}};
      if (seg.ContentSize)
        s.bytes.assign(seg.WorkingMem, seg.WorkingMem + seg.ContentSize);
      batch.segments.push_back(std::move(s));
    }
    done(info.MappingBase);
  }
  // The executor owns the mappings after seal.
  void deinitialize(ArrayRef<ExecutorAddr>, OnDeinitializedFunction done) override {
    done(Error::success());
  }
  void release(ArrayRef<ExecutorAddr>, OnReleasedFunction done) override {
    done(Error::success());
  }
};

// Objects refer to each other with 32-bit offsets. LLVM's default manager maps each object where the system has room, which can be more
// than 2 GB away from the others; here a program has one range, or an error.
class LocalMapper final : public InProcessMemoryMapper {
  const size_t limit;
  bool reserved = false;
public:
  LocalMapper(size_t page, size_t size) : InProcessMemoryMapper(page), limit(size) {}
  void reserve(size_t size, OnReservedFunction done) override {
    if (reserved || size > limit)
      return done(createStringError(Twine("the program does not fit into its ") + Twine(limit >> 20) + " MiB of memory"));
    reserved = true;
    InProcessMemoryMapper::reserve(size, std::move(done));
  }
};

// Keep addresses across batches, but only intern the symbols this patch asks
// for in its fresh execution session. No process-symbol fallback.
class ExecutorSymbols final : public DefinitionGenerator {
  const StringMap<uint64_t> &addresses;
public:
  explicit ExecutorSymbols(const StringMap<uint64_t> &a) : addresses(a) {}
  Error tryToGenerate(LookupState &, LookupKind, JITDylib &jd,
                      JITDylibLookupFlags, const SymbolLookupSet &requested) override {
    SymbolMap found;
    for (const auto &item : requested) {
      auto it = addresses.find(*item.first);
      if (it != addresses.end())
        found[item.first] = ExecutorSymbolDef(ExecutorAddr(it->second), JITSymbolFlags::Exported);
    }
    if (found.empty()) return Error::success();
    return jd.define(absoluteSymbols(std::move(found)));
  }
};

// The first session also supplies the target mangler during executor handshake.
const char *prepareJit(Batch *b) {
  if (b->jit) return nullptr;
  auto jit = LLJITBuilder().setNumCompileThreads(0)
    .setLinkProcessSymbolsByDefault(false)
    .setPlatformSetUp(setUpInactivePlatform)
    .setObjectLinkingLayerCreator([b](ExecutionSession &es, jitlink::JITLinkMemoryManager &)
        -> Expected<std::unique_ptr<ObjectLayer>> {
      auto mm = std::make_unique<MapperJITLinkMemoryManager>(
          b->page, std::make_unique<RemoteMapper>(*b));
      auto layer = std::make_unique<ObjectLinkingLayer>(es, std::move(mm));
      layer->addPlugin(std::make_shared<EHFrameCapturePlugin>(*b));
      return layer;
    }).create();
  if (!jit) { b->open = false; return b->fail(jit.takeError()); }
  b->jit = std::move(*jit);
  b->jit->getMainJITDylib().addGenerator(std::make_unique<ExecutorSymbols>(b->absolute));
  return nullptr;
}
}

// Null error means success. No LLVM types cross this interface.
#ifdef _WIN32
#define API extern "C" __declspec(dllexport)
#else
#define API extern "C" __attribute__((visibility("default")))
#endif
API Batch *lith_orc_connect(unsigned page, unsigned ehFlag) {
  if (!isPowerOf2_32(page)) return nullptr;
  InitializeNativeTarget();
  InitializeNativeTargetAsmPrinter();
  return new Batch(page, ehFlag);
}
API const char *lith_orc_begin_batch(Batch *b, uint64_t base, uint64_t size) {
  if (b->next == 1) return "the session has a program";
  if (!base || base % b->page || !size || size % b->page || size > UINT64_MAX - base)
    return "invalid remote reservation";
  if (b->next) b->jit.reset();
  b->segments.clear();
  b->ehFrames.clear();
  b->next = base;
  b->end = base + size;
  b->open = true;
  if (auto err = prepareJit(b)) { b->open = false; return err; }
  return nullptr;
}
// A program that runs in this process: `size` bytes for all of its objects. Everything but the memory manager is LLJIT's default.
API const char *lith_orc_begin_local(Batch *b, uint64_t size) {
  size_t page = sys::Process::getPageSizeEstimate();
  if (b->jit || b->next) return "the session has a program";
  if (!size || size % page || size > INT32_MAX) return "invalid size of a program";
  LLJITBuilder builder;
  builder.setMemoryManagerCreator([=](ExecutionSession &) -> Expected<std::unique_ptr<jitlink::JITLinkMemoryManager>> {
    return std::make_unique<MapperJITLinkMemoryManager>(size, std::make_unique<LocalMapper>(page, size));
  });
#ifdef _WIN32
  // LLJIT would take RuntimeDyld for COFF, which has a memory manager for each object.
  builder.setObjectLinkingLayerCreator([b](ExecutionSession &es, jitlink::JITLinkMemoryManager &mm) -> Expected<std::unique_ptr<ObjectLayer>> {
    auto layer = std::make_unique<ObjectLinkingLayer>(es, mm);
    layer->addPlugin(std::make_shared<EHFrameCapturePlugin>(*b));
    return layer;
  });
#endif
  auto jit = builder.create();
  if (!jit) return b->fail(jit.takeError());
  b->jit = std::move(*jit);
  b->jit->getExecutionSession().setErrorReporter([b](Error err) {
    if (!b->reasons.empty()) b->reasons += "; ";
    b->reasons += toString(std::move(err));
  });
  b->next = b->end = 1;
  b->open = true;
  return nullptr;
}
API const char *lith_orc_define_absolute(Batch *b, const char *name, uint64_t addr) {
  if (auto err = prepareJit(b)) return err;
  auto mangled = b->jit->mangle(name);
  auto old = b->absolute.find(mangled);
  if (old != b->absolute.end() && old->second == addr) return nullptr;
  if (b->open && old != b->absolute.end()) return "cannot rebind an open batch";
  if (b->open) {
    SymbolMap symbols;
    symbols[b->jit->mangleAndIntern(name)] = ExecutorSymbolDef(ExecutorAddr(addr), JITSymbolFlags::Exported);
    if (auto err = b->jit->getMainJITDylib().define(absoluteSymbols(std::move(symbols))))
      return b->fail(std::move(err));
  }
  // A refused address must not serve later batches.
  b->absolute[mangled] = addr;
  return nullptr;
}
API const char *lith_orc_add_object(Batch *b, const char *bytes, size_t size) {
  if (!b->open) return "no remote batch";
  auto obj = MemoryBuffer::getMemBufferCopy(StringRef(bytes, size));
  auto &es = b->jit->getExecutionSession();
  auto &jd = b->jit->getMainJITDylib();
  auto iface = getObjectFileInterface(es, obj->getMemBufferRef());
  if (!iface) return b->fail(iface.takeError());
  // Resolve collisions before adding definitions so ORC still rejects duplicate
  // strong definitions and discards weak ones exactly as for eager absolutes.
  auto names = SymbolLookupSet::fromMapKeys(iface->SymbolFlags, SymbolLookupFlags::WeaklyReferencedSymbol);
  auto flags = es.lookupFlags(LookupKind::Static, {{&jd, JITDylibLookupFlags::MatchAllSymbols}}, std::move(names));
  if (!flags) return b->fail(flags.takeError());
  if (auto err = b->jit->getObjTransformLayer().add(jd, std::move(obj), std::move(*iface)))
    return b->fail(std::move(err));
  return nullptr;
}
API const char *lith_orc_lookup(Batch *b, const char *name, uint64_t *address) {
  if (!b->open) return "no remote batch";
  JITDylibSearchOrder order{{&b->jit->getMainJITDylib(), JITDylibLookupFlags::MatchAllSymbols}};
  auto found = b->jit->getExecutionSession().lookup(order, b->jit->mangleAndIntern(name));
  if (!found) {
    b->fail(found.takeError());
    if (!b->reasons.empty()) b->error = std::move(b->reasons);
    b->reasons.clear();
    return b->error.c_str();
  }
  *address = found->getAddress().getValue();
  return nullptr;
}
// Return immutable segment views, valid until begin_batch or dispose.
struct SegmentView { uint64_t address, size, prot, contentSize; const char *content; };
// orc-remote.ts reads each view as five 64-bit words, and passes 64-bit counts.
static_assert(sizeof(SegmentView) == 40 && offsetof(SegmentView, contentSize) == 24 &&
              offsetof(SegmentView, content) == 32 && sizeof(size_t) == 8, "segment ABI");
API const char *lith_orc_seal(Batch *b, SegmentView *out, size_t capacity, size_t *count) {
  if (!b->open) return "no remote batch";
  *count = b->segments.size() + b->ehFrames.size();
  if (capacity < *count) return nullptr;
  for (const auto &s : b->segments)
    *out++ = {s.address, s.size, s.protection, s.bytes.size(), s.bytes.data()};
  for (const auto &eh : b->ehFrames)
    *out++ = {eh.address, eh.size, b->ehFlag, 0, nullptr};
  b->open = false;
  return nullptr;
}
API void lith_orc_dispose(Batch *b) { delete b; }

// A dev session spans multiple executor generations. Keep its kernel lock
// in the driver, outside Batch, with no inheritance by the linked program.
#ifdef _WIN32
#include <windows.h>
#include "llvm/Support/CRC.h"
#include "llvm/Support/Compression.h"
#include "llvm/Support/ErrorHandling.h"

// Official Windows LLVM 23 binary archives compile LLVMSupport with external
// zlib/zstd without shipping zs.lib / zstd_static.lib. Supply real IEEE CRC-32
// and report compression as unavailable (hot patches are uncompressed COFF).
namespace llvm {
uint32_t crc32(uint32_t CRC, ArrayRef<uint8_t> Data) {
  uint32_t c = ~CRC;
  for (uint8_t b : Data) {
    c ^= b;
    for (int i = 0; i < 8; i++) c = (c >> 1) ^ (0xEDB88320U & (0U - (c & 1U)));
  }
  return ~c;
}
uint32_t crc32(ArrayRef<uint8_t> Data) { return crc32(0, Data); }
void JamCRC::update(ArrayRef<uint8_t> Data) { CRC = ~crc32(~CRC, Data); }

namespace compression {
namespace zlib {
bool isAvailable() { return false; }
void compress(ArrayRef<uint8_t>, SmallVectorImpl<uint8_t> &, int) {
  report_fatal_error("zlib compression unavailable in Windows ORC shim");
}
Error decompress(ArrayRef<uint8_t>, uint8_t *, size_t &) {
  return createStringError("zlib decompression unavailable in Windows ORC shim");
}
Error decompress(ArrayRef<uint8_t>, SmallVectorImpl<uint8_t> &, size_t) {
  return createStringError("zlib decompression unavailable in Windows ORC shim");
}
}
namespace zstd {
bool isAvailable() { return false; }
void compress(ArrayRef<uint8_t>, SmallVectorImpl<uint8_t> &, int, bool) {
  report_fatal_error("zstd compression unavailable in Windows ORC shim");
}
Error decompress(ArrayRef<uint8_t>, uint8_t *, size_t &) {
  return createStringError("zstd decompression unavailable in Windows ORC shim");
}
Error decompress(ArrayRef<uint8_t>, SmallVectorImpl<uint8_t> &, size_t) {
  return createStringError("zstd decompression unavailable in Windows ORC shim");
}
}
const char *getReasonIfUnsupported(Format) {
  return "external zlib/zstd libraries are not shipped with Windows LLVM archives";
}
void compress(Params, ArrayRef<uint8_t>, SmallVectorImpl<uint8_t> &) {
  report_fatal_error("compression unavailable in Windows ORC shim");
}
Error decompress(DebugCompressionType, ArrayRef<uint8_t>, uint8_t *, size_t) {
  return createStringError("decompression unavailable in Windows ORC shim");
}
Error decompress(Format, ArrayRef<uint8_t>, SmallVectorImpl<uint8_t> &, size_t) {
  return createStringError("decompression unavailable in Windows ORC shim");
}
Error decompress(DebugCompressionType, ArrayRef<uint8_t>, SmallVectorImpl<uint8_t> &, size_t) {
  return createStringError("decompression unavailable in Windows ORC shim");
}
}
}

API void *lith_orc_acquire_session(const char *path) {
  int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, nullptr, 0);
  if (!n) return nullptr;
  std::vector<wchar_t> wide(n);
  if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, wide.data(), n)) return nullptr;
  HANDLE h = CreateFileW(wide.data(), GENERIC_READ | GENERIC_WRITE, 0, nullptr,
                         OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  return h == INVALID_HANDLE_VALUE ? nullptr : h;
}
API void lith_orc_release_session(void *h) { CloseHandle(h); }
#else
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>
API void *lith_orc_acquire_session(const char *path) {
  int fd = open(path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600);
  if (fd < 0) return nullptr;
  if (flock(fd, LOCK_EX | LOCK_NB)) {
    close(fd);
    return nullptr;
  }
  return new int(fd);
}
API void lith_orc_release_session(void *handle) {
  auto fd = static_cast<int *>(handle);
  close(*fd);
  delete fd;
}
#endif
