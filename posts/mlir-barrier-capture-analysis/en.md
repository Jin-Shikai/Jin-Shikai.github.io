## Background

1. A GPU kernel is multithreaded, and threads in the same group run into data races if they access shared memory carelessly. MLIR's gpu dialect has an op called `gpu.barrier`: no thread goes on until all threads have reached it. Inserting this op in the right places avoids data races, because the reads and writes of shared memory get synchronized. But inserting too many is too conservative and hurts performance, because threads that could run in parallel are all forced to wait.
2. There is a pass, [`gpu-eliminate-barriers`](https://github.com/llvm/llvm-project/blob/main/mlir/lib/Dialect/GPU/Transforms/EliminateBarriers.cpp), that removes redundant `gpu.barrier` ops. On each run it looks at the memory used before and after the op to work out whether a barrier has to stay, and removes the ones that don't. Concretely, if the same memory (memref) is written even once before it or after it, the barrier can't be removed, because a cross-thread write-after-read or read-after-write could happen. If everything is read-only, it can be removed.
3. To decide whether a piece of memory is written, checking whether it (or an alias of it) is the dst of a write is not enough. You also have to check whether its address has been captured. That means: if its address was ever stored into other memory (for example as the src of a memref.store), the address has escaped and some other Value has captured it. In that case the pass conservatively assumes this memory may be written, and the barriers related to it can't be removed.

## The problem

Look at this code

```mlir
// Memory shared by the threads
%tmp = memref.alloc() : memref<32xi32>
gpu.launch ... threads(%tx, %ty, %tz) ... { // Several threads start here. For each thread:
  %p = arith.select %c, %tmp, %a : memref<32xi32> // This select may make p an alias of tmp
  // Every thread writes [n].
  memref.store %x, %tmp[%tx] : memref<32xi32>  // This writes tmp[0]

  gpu.barrier

  // Every thread reads [0].
  %v = memref.load %p[%zero] : memref<32xi32>  // This reads tmp[0]
  memref.store %v, %out[%tx] : memref<32xi32>
}
```

![](fig-memory.svg)

## Analysis

"May access the same memory" is decided by `mayAlias(a, b)`. It goes through view-like ops such as `memref.subview` and `memref.cast` to find the base of each value. If the bases are the same, it is the same memory. If they differ, a few rules help the analysis,

and one of those rules is:
> A `memref.alloc` or `memref.alloca` that has not been captured does not alias any other base.

The rule is right, but it goes wrong when the "captured" analysis is inaccurate. Select-like ops were not counted as capturing before, so the base of p was p itself, it looked unrelated to tmp, and the barrier got deleted.

## The defects

Before the fix it was roughly:

```cpp
for (Operation *user : v.getUsers()) {
  // A user that is known to only read cannot capture.
  if (auto iface = dyn_cast<MemoryEffectOpInterface>(user)) {
    SmallVector<MemoryEffects::EffectInstance> effects;
    iface.getEffects(effects);
    if (llvm::all_of(effects, isRead)) // If every memory effect of a value's user op is a read, it doesn't capture
      continue;
  }

  // When an operation is known to create an alias, consider if the
  // source is captured as well.
  if (Value v = propagatesCapture(user)) {  // If a value's user captures, go on and analyze its result
    todo.push_back(v);
    continue;
  }

  std::optional<bool> knownCaptureStatus = getKnownCapturingStatus(user, v);
  if (!knownCaptureStatus || *knownCaptureStatus)  // If it isn't "known not to capture", conservatively count it as a capture
    return true;
}
```

`%tmp` has two users. The store writes data into `%tmp`, which is not a capture. The select turns `%tmp` into `%p`, and that already is a capture. But it was not caught, because:

1. The read-only check comes first, and it also passes when there is nothing to check. `arith.select` is `Pure`, it implements `MemoryEffectOpInterface`, and the memory effects it reports are an empty list. So `llvm::all_of` returns true on the empty list, the select is treated as "read-only", and the loop moves on to the next user
2. Alias propagation went in the wrong direction. `propagatesCapture` returned the view's src, when it should have gone on to analyze its dst. The view's src is the very value being analyzed. This problem happened to be skipped by defect 1, otherwise pushing the same value back again and again would have been an infinite loop
3. No rule said that a select forwards its operands. `getKnownCapturingStatus` only knew store and `memref.dealloc`

So `maybeCaptured(%tmp)` returned false, `mayAlias(%tmp, %p)` returned false, the pass found no conflict, and it deleted the barrier.

The walk over the users of `%tmp` before the fix:

![](fig-users-before.svg)

## The fix

The fix changes the order inside the loop a little: first check alias propagation, then look at the ops known not to capture, then check whether the user's memory effects are read-only, and if none of these apply, conservatively return captured as the result

```cpp
for (Operation *user : v.getUsers()) {
  // When an operation is known to create aliases of the value, consider
  // if the aliases are captured as well.
  propagatesCapture(user, v, todo);

  // Use what is known about the specific operation, if anything.
  std::optional<bool> knownCaptureStatus = getKnownCapturingStatus(user, v);
  if (knownCaptureStatus) {
    if (*knownCaptureStatus)
      return true;
    continue;
  }

  // A user that is known to only read cannot capture.
  // (the memory-effect check from before, unchanged)

  // Conservatively assume that anything else captures.
  return true;
}
```

It also adds select-like ops to the list of known ops: if this v comes from the true or the false value, it counts as captured


The walk over the users of `%tmp` after the fix:

![](fig-users-after.svg)
