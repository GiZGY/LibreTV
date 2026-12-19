import {QueueClient} from '@vercel/queue';
import {catalogDelivery} from './catalog-queue.mjs';

export const {start,worker}=catalogDelivery({
  queue:new QueueClient({region:'iad1'}),
  progress:event=>console.info(JSON.stringify(event))
});
