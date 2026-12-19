import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import * as QRCode from 'qrcode';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles, UserRole } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { CreateTicketBatchDto } from './dto/create-ticket-batch.dto';
import { TicketBatchesService } from './ticket-batches.service';

@ApiTags('admin/ticket-batches')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('admin/ticket-batches')
export class TicketBatchesController {
  constructor(private readonly service: TicketBatchesService) {}

  @Get()
  list() {
    return this.service.list();
  }

  @Post()
  create(
    @CurrentUser() user: { id: string },
    @Body() dto: CreateTicketBatchDto,
  ) {
    return this.service.create(user.id, dto);
  }

  @Get(':id/report')
  report(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.report(id);
  }
}

const esc = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/** Public ticket link from the WhatsApp message (batches and gifted tickets). */
@Controller('t')
export class PublicTicketController {
  constructor(private readonly service: TicketBatchesService) {}

  @Get(':token/qr.png')
  @ApiExcludeEndpoint()
  async qr(@Param('token') token: string, @Res() res: Response) {
    const t = await this.service.findPublic(token);
    if (!t) return res.status(404).send('Not found');
    const png = await QRCode.toBuffer(t.qrData ?? token, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 600,
    });
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.type('png').send(png);
  }

  @Get(':token')
  @ApiExcludeEndpoint()
  async page(@Param('token') token: string, @Res() res: Response) {
    const t = await this.service.findPublic(token);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'",
    );
    const expired = !!t?.expiresAt && new Date(t.expiresAt) < new Date();
    const state = !t
      ? 'الرابط غير صالح.'
      : t.ticketStatus === 'used'
        ? 'تم استخدام هذه التذكرة.'
        : expired ||
            t.ticketStatus === 'expired' ||
            t.ticketStatus === 'cancelled'
          ? 'انتهت صلاحية هذه التذكرة.'
          : null;
    const until = t?.expiresAt
      ? new Intl.DateTimeFormat('ar-SA-u-ca-gregory', {
          timeZone: 'Asia/Riyadh',
          dateStyle: 'long',
        }).format(new Date(t.expiresAt))
      : null;
    return res.status(t ? 200 : 404).type('html').send(`<!doctype html>
<html lang="ar" dir="rtl">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>تذكرة كانتيك المجانية</title>
    <style>
      body { font-family: system-ui, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f6f6f8; color: #111; }
      main { background: #fff; border-radius: 20px; padding: 24px; width: min(92vw, 380px); text-align: center; box-shadow: 0 10px 30px rgba(0,0,0,.08); }
      img { width: 100%; max-width: 300px; }
      p { margin: 6px 0; }
      .state { color: #b91c1c; font-weight: 700; }
      a { display: block; margin-top: 16px; padding: 14px; border-radius: 12px; background: #111; color: #fff; text-decoration: none; }
    </style>
  </head>
  <body>
    <main>
      <h1>${t?.offerTitle ? esc(t.offerTitle) : 'تذكرة دخول مجانية'}</h1>
      ${t?.name ? `<p>${esc(t.name)}</p>` : ''}
      ${t ? `<p>الفرع: ${esc(t.branchName)}</p>` : ''}
      ${until ? `<p>صالحة حتى: ${esc(until)}</p>` : ''}
      ${state ? `<p class="state">${state}</p>` : `<img src="/t/${esc(token)}/qr.png" alt="QR" /><p>${t?.registered ? 'اعرض الرمز عند الدخول.' : '<b>الرمز غير مفعّل بعد.</b> سجّل في التطبيق بنفس رقم الجوال ليعمل، ثم اعرضه عند الدخول.'}</p>`}
      <a href="/app">حمّل التطبيق</a>
    </main>
  </body>
</html>`);
  }
}
