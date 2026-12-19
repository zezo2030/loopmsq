import {
  IsDateString,
  IsIn,
  IsOptional,
  IsUUID,
  Matches,
} from 'class-validator';
import { KNOWN_METHODS } from './financial-report';

export class FinancialReportQueryDto {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsUUID() branchId?: string;

  @IsOptional()
  @IsIn([
    'ticket',
    'offer',
    'subscription',
    'gift',
    'trip',
    'event',
    'wallet',
    'other',
  ])
  service?: string;

  @IsOptional() @IsIn([...KNOWN_METHODS, 'other']) method?: string;

  // Comma-separated payment statuses.
  @IsOptional()
  @Matches(
    /^(pending|processing|completed|failed|refunded|partially_refunded)(,(pending|processing|completed|failed|refunded|partially_refunded))*$/,
  )
  status?: string;
}

export const OPERATIONS_TABS = [
  'customers',
  'subscriptions',
  'events',
  'offers',
  'gifts',
  'tickets',
  'visits',
] as const;

export class OperationsReportQueryDto {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsUUID() branchId?: string;

  // events: event | trip; offers: coupon kind; tickets and visits: what was used.
  @IsOptional()
  @IsIn([
    'event',
    'trip',
    'regular',
    'welcome',
    'campaign',
    'reward',
    'ticket',
    'offer',
    'subscription',
    'free',
  ])
  kind?: string;

  // Orders paid with this method.
  @IsOptional() @IsIn([...KNOWN_METHODS, 'other']) method?: string;

  // The tab's own order status: payment (customers), subscription, request (events) or gift.
  @IsOptional() @Matches(/^[a-z_]{1,30}$/) status?: string;
}
