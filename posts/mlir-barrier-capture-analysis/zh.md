## 背景

1. GPU kernel是多线程的，同组线程在访问共享内存的时候如果处理不当会遇到数据冒险问题。在mlir的gpu方言里有一个op是`gpu.barrier`，所有线程都到达它后才继续。正确地插入这个op可以避免数据冒险问题，因为读写共享内存的操作被同步了。但是插入过多太保守了又影响执行效率，因为能并行执行的线程都被迫等待了。
2. 有一个pass是[`gpu-eliminate-barriers`](https://github.com/llvm/llvm-project/blob/main/mlir/lib/Dialect/GPU/Transforms/EliminateBarriers.cpp),用于消除多余的`gpu.barrier`。每次执行通过这个op前后的内存使用，来识别出一个barrier有没有必要留下，对于没必要的就消除。具体就是在它之前和它之后，对于同一块内存(memref)只要有一次写，就不能删除，因为可能发生跨线程读后写、跨线程写后读。如果都是只读，就可以删除。
3. 对于判断一块内存有没有被写入，不仅要看它（以及它的别名）是不是作为写操作的dst，还要看它的地址有没有被captured，即捕获，意思是它的地址如果被存进过其他内存(比如作为memref.store的src)，就相当于它的地址逃逸了，被其他Value捕获了。这个时候就保守地认为这个内存地址可能会被写入。跟它有关的barrier就不能删。

## 问题

看这块代码

```mlir
// 线程共享的内存
%tmp = memref.alloc() : memref<32xi32>
gpu.launch ... threads(%tx, %ty, %tz) ... { // 在这里开多个线程，对于每个线程：
  %p = arith.select %c, %tmp, %a : memref<32xi32> // 这个select可能把p变成tmp的别名
  // 每个线程写[n]。
  memref.store %x, %tmp[%tx] : memref<32xi32>  // 这里对tmp[0]写

  gpu.barrier

  // 每个线程都读[0]。
  %v = memref.load %p[%zero] : memref<32xi32>  // 这里对tmp[0]读
  memref.store %v, %out[%tx] : memref<32xi32>
}
```

![](fig-memory.svg)

## 分析

“可能访问同一块内存”由`mayAlias(a, b)`判断。它通过`memref.subview`、`memref.cast` 这类view-like的op，找到两个值各自的base，如果base一样则是同一块内存，如果不一样就有几个规则辅助分析，

其中有一个规则是：
> 没有被捕获的 `memref.alloc` 或 `memref.alloca`，不会和其他任何 base 互为别名。

这个规则是对的，但是"被捕获"的分析如果不准确就有问题，select-like的op之前没被算作会capture，所以p的base就是自己，于是看起来跟tmp没关系，导致barrier被删掉了。

## 缺陷

修复前大概是：

```cpp
for (Operation *user : v.getUsers()) {
  // A user that is known to only read cannot capture.
  if (auto iface = dyn_cast<MemoryEffectOpInterface>(user)) {
    SmallVector<MemoryEffects::EffectInstance> effects;
    iface.getEffects(effects);
    if (llvm::all_of(effects, isRead)) // 如果一个value的user op的内存效果都是只读，就不会捕获
      continue;
  }

  // When an operation is known to create an alias, consider if the
  // source is captured as well.
  if (Value v = propagatesCapture(user)) {  // 如果一个value的user会捕获，就把它的结果继续分析
    todo.push_back(v);
    continue;
  }

  std::optional<bool> knownCaptureStatus = getKnownCapturingStatus(user, v);
  if (!knownCaptureStatus || *knownCaptureStatus)  // 如果不是”已知的不捕获“，就保守算作捕获
    return true;
}
```

`%tmp`有两个user。store往`%tmp`里写数据，不算捕获。select把`%tmp`换成`%p`了，这里其实已经捕获了。但是没捕获是因为：

1. 只读检查排在最前面，而且没有东西可查时也算通过。`arith.select`是`Pure`的，它实现了`MemoryEffectOpInterface`，报告内存效果是空列表。结果`llvm::all_of`对空列表返回true，select被当成“只读”，循环接着看下一个user
2. 别名传播的方向反了。`propagatesCapture`返回的是view的src，本来应该要继续分析它的dst的。结果view的src就是正在分析的这个value，这个问题恰好被缺陷1给跳过了，不然反复push_back同一个值就死循环了
3. 没有规则说明select会转发它的操作数。`getKnownCapturingStatus`只认识store和`memref.dealloc`

于是`maybeCaptured(%tmp)`返回 false，`mayAlias(%tmp, %p)`返回false，pass找不到冲突，删掉了barrier。

修复前，对`%tmp`的 user 的遍历：

![](fig-users-before.svg)

## 修复

修复后把循环内的顺序调整了一下，先检查别名传播，然后看已知的不会捕获的op，再看user是不是read-only的memory effect，如果都不是，最终保守地返回captured的结果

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

并且把select-like的op加进已知op列表里，如果这个v来自true或者false就认为是captured


修复后，对`%tmp`的 user 的遍历：

![](fig-users-after.svg)
