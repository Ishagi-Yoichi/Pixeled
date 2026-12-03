import amqp from "amqplib";
import { setTimeout as sleep } from "node:timers/promises";

export const IMAGE_QUEUE = "image_tasks";
const CONNECT_TIMEOUT_MS = 5_000;
const CONFIRM_TIMEOUT_MS = 5_000;
const MAX_PENDING_CONFIRMS = 32;
const RECONNECT_DELAY_MS = 2_000;

let publisher;
let connecting;

export async function openRabbitConnection() {
  const connection = await amqp.connect(process.env.RABBITMQ_CONNECTION, {
    timeout: CONNECT_TIMEOUT_MS,
  });
  connection.on("error", (error) => {
    console.error("RabbitMQ connection error:", error.code || error.name);
  });
  return connection;
}

async function createPublisher() {
  const connection = await openRabbitConnection();
  try {
    const channel = await connection.createConfirmChannel();
    const context = {
      channel,
      queues: new Map(),
      pending: 0,
      writable: true,
    };
    const clearPublisher = () => {
      if (publisher === context) publisher = undefined;
    };
    channel.once("close", () => {
      clearPublisher();
      void connection.close().catch(() => {});
    });
    channel.on("error", (error) => {
      console.error("RabbitMQ publisher error:", error.code || error.name);
    });
    channel.on("drain", () => {
      context.writable = true;
    });
    connection.once("close", clearPublisher);
    publisher = context;
    return context;
  } catch (error) {
    await connection.close().catch(() => {});
    throw error;
  }
}

function getPublisher() {
  if (publisher) return Promise.resolve(publisher);
  connecting ??= createPublisher().finally(() => {
    connecting = undefined;
  });
  return connecting;
}

function assertQueue(context, name) {
  if (!context.queues.has(name)) {
    const assertion = context.channel.assertQueue(name, { durable: true });
    context.queues.set(name, assertion);
  }
  return context.queues.get(name);
}

export async function connectRabbitMQ() {
  try {
    const context = await getPublisher();
    await assertQueue(context, IMAGE_QUEUE);
  } catch (error) {
    console.error("RabbitMQ publisher unavailable:", error.code || error.name);
  }
}

export async function publishToQueue(name, message) {
  try {
    const context = await getPublisher();
    if (!context.writable || context.pending >= MAX_PENDING_CONFIRMS) return false;
    context.pending += 1;

    try {
      await assertQueue(context, name);
      if (!context.writable) return false;
      return await new Promise((resolve) => {
        const deadline = setTimeout(() => {
          if (publisher === context) publisher = undefined;
          void context.channel.close().catch(() => {});
          resolve(false);
        }, CONFIRM_TIMEOUT_MS);
        try {
          context.writable = context.channel.sendToQueue(
            name,
            Buffer.from(JSON.stringify(message)),
            { persistent: true, contentType: "application/json" },
            (error) => {
              clearTimeout(deadline);
              resolve(!error);
            },
          );
        } catch (error) {
          clearTimeout(deadline);
          console.error("RabbitMQ publish failed:", error.code || error.name);
          resolve(false);
        }
      });
    } finally {
      context.pending -= 1;
    }
  } catch (error) {
    console.error("RabbitMQ publish unavailable:", error.code || error.name);
    return false;
  }
}

export function sendToQueue(message) {
  return publishToQueue(IMAGE_QUEUE, message);
}

export async function consumeQueue(name, handleMessage, { prefetch = 1 } = {}) {
  for (;;) {
    let connection;
    try {
      connection = await openRabbitConnection();
      const channel = await connection.createChannel();
      channel.on("error", (error) => {
        console.error("RabbitMQ consumer error:", error.code || error.name);
      });
      const disconnected = new Promise((resolve) => {
        connection.once("close", resolve);
        channel.once("close", resolve);
      });
      await channel.assertQueue(name, { durable: true });
      await channel.prefetch(prefetch);
      await channel.consume(name, (message) => {
        if (!message) {
          void connection.close().catch(() => {});
          return;
        }
        void Promise.resolve()
          .then(() => handleMessage(message))
          .then(() => channel.ack(message))
          .catch((error) => {
            console.error("RabbitMQ delivery interrupted:", error.code || error.name);
            // Closing the channel requeues unacknowledged deliveries with a reconnect delay.
            void channel.close().catch(() => {});
          });
      });
      console.log(`RabbitMQ consumer ready: ${name}`);
      await disconnected;
    } catch (error) {
      console.error("RabbitMQ consumer unavailable:", error.code || error.name);
    } finally {
      await connection?.close().catch(() => {});
    }
    await sleep(RECONNECT_DELAY_MS);
  }
}
