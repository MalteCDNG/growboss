import { Injectable, MessageEvent } from '@nestjs/common';
import { interval, map, merge, Observable, Subject } from 'rxjs';

@Injectable()
export class RealtimeService {
  private readonly changes = new Subject<MessageEvent>();
  emit(type: string, data: unknown, context: { nodeId?: string; plantId?: string } = {}): void {
    this.changes.next({ data: { type, ...context, data }, retry: 3000 });
  }
  stream(): Observable<MessageEvent> {
    return merge(
      this.changes.asObservable(),
      interval(15000).pipe(
        map(() => ({ data: { type: 'heartbeat', timestamp: new Date().toISOString() } })),
      ),
    );
  }
}
