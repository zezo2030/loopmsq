import { Process, Processor } from '@nestjs/bull';
import type { Job } from 'bull';
import {
  TICKET_BATCH_QUEUE,
  TicketBatchesService,
} from './ticket-batches.service';

@Processor(TICKET_BATCH_QUEUE)
export class TicketBatchesProcessor {
  constructor(private readonly service: TicketBatchesService) {}

  @Process('process')
  handle(job: Job<{ batchId: string }>) {
    return this.service.process(job.data.batchId);
  }
}
