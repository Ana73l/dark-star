# Events and event streams

Events are growable SoA streams. Register each descriptor with `registerEvent()` in the shared bootstrap.

- `event(schema, { pageCapacity })` sets the number of events per page. The default is 1,024, and a page capacity of zero disables emission.
- Both `read(descriptor)` and `write(descriptor)` resolve to the same `EventStreamWriter`. Declare write access in systems that call `emit()` or `clear()`.
- `emit()` appends to the producer's own pages. A full page advances to the next retained page or allocates one. Omitted fields start at their zero values.
- In multithreaded worlds, the producer stage publishes updated counts and newly allocated shared buffers before the next stage. Order readers after the producer when they need its events in the current tick.
- Read with `get(index)`, `getInto(index, view)`, `each(callback)`, or `for (const [count, arrays] of stream)` for direct page access. Pages are visited in producer order. Work stealing can change the assignment of events to producers.
- `clear()` resets the local view immediately and the other threads at the next publication. Schedule clearing in an ordered stage away from concurrent producers. The clearing thread can emit again in that stage. The world retains each producer's pages for reuse until disposal. Event views refer to the storage that the producer can reuse after a clear.
