import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import { AdminGuard } from '../../common/guards/admin.guard';
import { AdminConfigService } from './admin-config.service';
import { UpdateSmsConfigDto } from './dto/update-sms-config.dto';
import { TestWhatsAppTemplateDto } from './dto/test-whatsapp-template.dto';
import { NotificationsService } from '../notifications/notifications.service';
import type { WhatsAppMessageSource } from '../../database/entities/whatsapp-message.entity';
import { UpdateOtpConfigDto } from './dto/update-otp-config.dto';
import { UpdatePrivateEventTermsDto } from './dto/update-private-event-terms.dto';
import { UpdateExpiryRemindersDto } from './dto/update-expiry-reminders.dto';
import { UpdateAppVersionConfigDto } from './dto/update-app-version-config.dto';

@ApiTags('admin-config')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), AdminGuard)
@Controller('admin/config')
export class AdminConfigController {
  constructor(
    private readonly service: AdminConfigService,
    private readonly notifications: NotificationsService,
  ) {}

  @Get('sms')
  @ApiOperation({ summary: 'Get WhatsApp configuration (masked)' })
  async getSms() {
    return this.service.getSmsConfig(true);
  }

  @Put('sms')
  @ApiOperation({ summary: 'Update WhatsApp configuration' })
  async updateSms(@Body() dto: UpdateSmsConfigDto) {
    return this.service.updateSmsConfig(dto);
  }

  @Post('sms/test')
  @ApiOperation({ summary: 'Send a test WhatsApp OTP message' })
  async testSms(@Body() body: { to: string; message: string }) {
    return this.service.testSms(body.to, body.message);
  }

  @Get('whatsapp')
  @ApiOperation({ summary: 'Get WhatsApp configuration (masked)' })
  async getWhatsApp() {
    return this.service.getSmsConfig(true);
  }

  @Put('whatsapp')
  @ApiOperation({ summary: 'Update WhatsApp configuration' })
  async updateWhatsApp(@Body() dto: UpdateSmsConfigDto) {
    return this.service.updateSmsConfig(dto);
  }

  @Post('whatsapp/test')
  @ApiOperation({ summary: 'Send a test WhatsApp OTP message' })
  async testWhatsApp(@Body() body: { to: string; message: string }) {
    return this.service.testSms(body.to, body.message);
  }

  @Post('whatsapp/test-gift-template')
  @ApiOperation({ summary: 'Send a test WhatsApp gift template message' })
  async testGiftTemplate(
    @Body()
    body: {
      to: string;
      senderName: string;
      productTitle: string;
      branchName: string;
      claimUrl: string;
    },
  ) {
    return this.service.testGiftTemplate(body);
  }

  @Post('whatsapp/test-template')
  @ApiOperation({
    summary: 'Send any approved WhatsApp template to one number',
  })
  async testWhatsAppTemplate(@Body() dto: TestWhatsAppTemplateDto) {
    return this.service.testWhatsAppTemplate(dto);
  }

  @Get('whatsapp/messages')
  @ApiOperation({ summary: 'WhatsApp template messages with their status' })
  async listWhatsAppMessages(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('source') source?: WhatsAppMessageSource,
    @Query('referenceId') referenceId?: string,
  ) {
    return this.notifications.listWhatsAppMessages({
      page,
      limit,
      source,
      referenceId,
    });
  }

  @Get('otp')
  @ApiOperation({ summary: 'Get OTP configuration' })
  async getOtp() {
    return this.service.getOtpConfig();
  }

  @Put('otp')
  @ApiOperation({ summary: 'Update OTP configuration' })
  async updateOtp(@Body() dto: UpdateOtpConfigDto) {
    return this.service.updateOtpConfig(dto);
  }

  @Get('private-event-terms')
  @ApiOperation({ summary: 'Get private event terms configuration' })
  async getPrivateEventTerms() {
    return this.service.getPrivateEventTermsConfig();
  }

  @Put('private-event-terms')
  @ApiOperation({ summary: 'Update private event terms configuration' })
  async updatePrivateEventTerms(@Body() dto: UpdatePrivateEventTermsDto) {
    return this.service.updatePrivateEventTermsConfig(dto);
  }

  @Get('expiry-reminders')
  @ApiOperation({ summary: 'Get expiry reminder timing' })
  async getExpiryReminders() {
    return this.service.getExpiryRemindersConfig();
  }

  @Put('expiry-reminders')
  @ApiOperation({ summary: 'Update expiry reminder timing' })
  async updateExpiryReminders(@Body() dto: UpdateExpiryRemindersDto) {
    return this.service.updateExpiryRemindersConfig(dto);
  }

  @Get('app-version')
  @ApiOperation({ summary: 'Get forced-update / app version configuration' })
  async getAppVersion() {
    return this.service.getAppVersionConfig();
  }

  @Put('app-version')
  @ApiOperation({ summary: 'Update forced-update / app version configuration' })
  async updateAppVersion(@Body() dto: UpdateAppVersionConfigDto) {
    return this.service.updateAppVersionConfig(dto);
  }
}
