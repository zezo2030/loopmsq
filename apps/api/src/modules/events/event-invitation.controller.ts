import { Controller, Get, Param, Res } from '@nestjs/common';
import { ApiExcludeEndpoint } from '@nestjs/swagger';
import type { Response } from 'express';
import { EventsService } from './events.service';
import { invitationPage } from './invitation-page';

/** Invitation link a customer shares with guests (at the domain root). */
@Controller('i')
export class EventInvitationController {
  constructor(private readonly events: EventsService) {}

  @Get(':token')
  @ApiExcludeEndpoint()
  async page(@Param('token') token: string, @Res() res: Response) {
    const invitation = await this.events.findInvitation(token);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'",
    );
    return res
      .status(invitation ? 200 : 404)
      .type('html')
      .send(invitationPage(invitation));
  }
}
