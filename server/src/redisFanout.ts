import { createClient } from 'redis';
import type { HubFanoutTransport } from './wsHub';

const CHANNEL = 'krikbuzz:fanout:v1';

export class RedisFanout implements HubFanoutTransport {
  private readonly publisher;
  private readonly subscriber;

  constructor(url: string) {
    this.publisher = createClient({ url });
    this.subscriber = this.publisher.duplicate();
    this.publisher.on('error', (err) => console.error('[redis] Publisher error:', err));
    this.subscriber.on('error', (err) => console.error('[redis] Subscriber error:', err));
  }

  async connect(): Promise<void> {
    await Promise.all([this.publisher.connect(), this.subscriber.connect()]);
  }

  async subscribe(onMessage: (message: string) => void): Promise<void> {
    await this.subscriber.subscribe(CHANNEL, onMessage);
  }

  async publish(message: string): Promise<void> {
    await this.publisher.publish(CHANNEL, message);
  }

  async close(): Promise<void> {
    await Promise.all([
      this.publisher.isOpen ? this.publisher.quit() : Promise.resolve(),
      this.subscriber.isOpen ? this.subscriber.quit() : Promise.resolve(),
    ]);
  }
}

export async function connectRedisFanout(url: string): Promise<RedisFanout> {
  const transport = new RedisFanout(url);
  try {
    await transport.connect();
    return transport;
  } catch (err) {
    try {
      await transport.close();
    } catch (closeError) {
      console.error('[redis] Failed to close clients after a connection failure:', closeError);
    }
    throw err;
  }
}
