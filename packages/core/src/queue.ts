import {
  SQSClient,
  CreateQueueCommand,
  GetQueueUrlCommand,
  SendMessageCommand,
  ReceiveMessageCommand,
  DeleteMessageCommand,
} from '@aws-sdk/client-sqs';
import { env } from './env.ts';

// ElasticMQ speaks SQS. Same SDK as production (STACK.md) — the pipeline is
// genuinely async: nothing is chunked or embedded on the request path.
export const sqs = new SQSClient({
  endpoint: env.sqsEndpoint,
  region: 'elasticmq',
  credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
});

let cachedUrl: string | undefined;

export async function ensureQueue(): Promise<string> {
  if (cachedUrl) return cachedUrl;
  try {
    const res = await sqs.send(new GetQueueUrlCommand({ QueueName: env.sqsQueue }));
    cachedUrl = res.QueueUrl!;
  } catch {
    const res = await sqs.send(new CreateQueueCommand({ QueueName: env.sqsQueue }));
    cachedUrl = res.QueueUrl!;
  }
  return cachedUrl!;
}

export type IngestMessage = { documentId: string };

export async function enqueueIngest(msg: IngestMessage): Promise<void> {
  const url = await ensureQueue();
  await sqs.send(new SendMessageCommand({ QueueUrl: url, MessageBody: JSON.stringify(msg) }));
}

export async function receiveIngest(waitSeconds = 5) {
  const url = await ensureQueue();
  const res = await sqs.send(
    new ReceiveMessageCommand({
      QueueUrl: url,
      MaxNumberOfMessages: 1,
      WaitTimeSeconds: waitSeconds,
    }),
  );
  return res.Messages ?? [];
}

export async function deleteIngest(receiptHandle: string): Promise<void> {
  const url = await ensureQueue();
  await sqs.send(new DeleteMessageCommand({ QueueUrl: url, ReceiptHandle: receiptHandle }));
}
