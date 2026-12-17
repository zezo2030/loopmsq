import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
  UseGuards,
  ForbiddenException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ReportsService } from './reports.service';
import {
  FinancialReportQueryDto,
  OPERATIONS_TABS,
  OperationsReportQueryDto,
} from './financial-report.dto';
import { OperationsReportService } from './operations-report.service';
import type { Response } from 'express';
import { AuthGuard } from '@nestjs/passport';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles, UserRole } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { User } from '../../database/entities/user.entity';

@ApiTags('reports')
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly operations: OperationsReportService,
  ) {}

  @Get('overview')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.BRANCH_MANAGER)
  @ApiBearerAuth()
  async overview(
    @CurrentUser() user: User,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    // Enforce branch scoping for branch managers
    if (user.roles?.includes(UserRole.BRANCH_MANAGER)) {
      if (!user.branchId) {
        throw new ForbiddenException('Not allowed');
      }
      branchId = user.branchId;
    }
    const data = await this.reports.overview({ from, to, branchId });
    return this.maskRevenue(data, user);
  }

  @Get('financial')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.BRANCH_MANAGER)
  @ApiBearerAuth()
  async financial(
    @CurrentUser() user: User,
    @Query() query: FinancialReportQueryDto,
  ) {
    if (user.roles?.includes(UserRole.BRANCH_MANAGER)) {
      if (!user.branchId || !this.canViewRevenue(user)) {
        throw new ForbiddenException('Revenue access required');
      }
      query.branchId = user.branchId;
    }
    return this.reports.financial(query);
  }

  @Get('operations/customer/:userId')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.BRANCH_MANAGER)
  @ApiBearerAuth()
  async operationsCustomer(
    @CurrentUser() user: User,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.operations.customer(userId, this.revenueBranch(user));
  }

  @Get('operations/:tab')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.BRANCH_MANAGER)
  @ApiBearerAuth()
  async operationsReport(
    @CurrentUser() user: User,
    @Param('tab') tab: string,
    @Query() query: OperationsReportQueryDto,
  ) {
    if (!(OPERATIONS_TABS as readonly string[]).includes(tab)) {
      throw new NotFoundException();
    }
    query.branchId = this.revenueBranch(user) ?? query.branchId;
    return this.operations[tab as (typeof OPERATIONS_TABS)[number]](query);
  }

  @Get('export')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.BRANCH_MANAGER)
  @ApiBearerAuth()
  async export(
    @CurrentUser() user: User,
    @Res() res: Response,
    @Query('type') type: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    // Enforce branch scoping for branch managers
    if (user.roles?.includes(UserRole.BRANCH_MANAGER)) {
      if (!user.branchId) {
        throw new ForbiddenException('Not allowed');
      }
      // Branch managers without revenue access cannot export financial reports
      if (!this.canViewRevenue(user)) {
        throw new ForbiddenException(
          'Revenue access required to export reports',
        );
      }
      branchId = user.branchId;
    }
    const data = await this.reports.overview({ from, to, branchId });
    const csv = this.toCSV(type || 'overview', data);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${type || 'overview'}.csv"`,
    );
    res.send(csv);
  }

  /** A branch manager's own branch (they need revenue access); undefined for admins. */
  private revenueBranch(user: User): string | undefined {
    if (!user.roles?.includes(UserRole.BRANCH_MANAGER)) return undefined;
    if (!user.branchId || !this.canViewRevenue(user)) {
      throw new ForbiddenException('Revenue access required');
    }
    return user.branchId;
  }

  private canViewRevenue(user: User): boolean {
    if (!user.roles?.includes(UserRole.BRANCH_MANAGER)) return true;
    return user.permissions?.canViewRevenue ?? true;
  }

  private maskRevenue(data: any, user: User) {
    if (this.canViewRevenue(user)) return data;
    return {
      ...data,
      revenueByMethod: {},
      revenueHidden: true,
    };
  }

  private toCSV(name: string, data: any) {
    if (name === 'overview') {
      const rows = [
        ['metric', 'value'],
        ['bookings_total', data.bookings.total],
        ['bookings_confirmed', data.bookings.confirmed],
        ['bookings_cancelled', data.bookings.cancelled],
        ['scans', data.scans],
        ...Object.entries(data.revenueByMethod).map(([k, v]) => [
          `revenue_${k}`,
          v,
        ]),
      ];
      return rows.map((r) => r.join(',')).join('\n');
    }
    return 'metric,value\n';
  }
}
