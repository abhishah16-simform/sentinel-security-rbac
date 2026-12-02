import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AccessReviewsModule } from '../access-reviews/access-reviews.module';
import { AccessRulesModule } from '../access-rules/access-rules.module';
import { AuthorizationServerModule } from '../authorization-server/authorization-server.module';
import { RateLimitingModule } from '../rate-limiting/rate-limiting.module';
import { SchedulerService } from './scheduler.service';

/** The Scheduler: one cron job that calls into the modules owning each clean-up task. */
@Module({
  imports: [ScheduleModule.forRoot(), AccessReviewsModule, AccessRulesModule, AuthorizationServerModule, RateLimitingModule],
  providers: [SchedulerService],
})
export class SchedulerModule {}
