import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RedisService } from '../../utils/redis.service';
import { Banner } from '../../database/entities/banner.entity';
import { Offer } from '../../database/entities/offer.entity';
import { Activity } from '../../database/entities/activity.entity';
import { OrganizingBranch } from '../../database/entities/organizing-branch.entity';
import { IntroVideo } from '../../database/entities/intro-video.entity';
import { AdminNotificationsService } from '../admin-notifications/admin-notifications.service';
import { resolveBranchTargets } from '../../common/utils/branch-targets.util';

@Injectable()
export class HomeAdminService {
  constructor(
    @InjectRepository(Banner) private readonly bannerRepo: Repository<Banner>,
    @InjectRepository(Offer) private readonly offerRepo: Repository<Offer>,
    @InjectRepository(Activity)
    private readonly activityRepo: Repository<Activity>,
    @InjectRepository(OrganizingBranch)
    private readonly organizingBranchRepo: Repository<OrganizingBranch>,
    @InjectRepository(IntroVideo)
    private readonly introVideoRepo: Repository<IntroVideo>,
    private readonly redis: RedisService,
    private readonly adminNotifications: AdminNotificationsService,
  ) {}

  // Banner
  listBanners() {
    return this.bannerRepo.find({ order: { createdAt: 'DESC' } as any });
  }
  async createBanner(dto: Partial<Banner>) {
    const entity = this.bannerRepo.create(dto);
    const saved = await this.bannerRepo.save(entity);
    await this.redis.del('home:v1');
    await this.adminNotifications.notify({
      type: 'BANNER_CREATED',
      severity: 'info',
      title: 'بانر جديد',
      body: (saved as any).title || (saved as any).title_ar || 'بانر',
      resourceType: 'banner',
      resourceId: saved.id,
    });
    return saved;
  }
  async updateBanner(id: string, dto: Partial<Banner>) {
    const res = await this.bannerRepo.update(id, dto);
    await this.redis.del('home:v1');
    return res;
  }
  async deleteBanner(id: string) {
    const found = await this.bannerRepo.findOne({ where: { id } });
    const res = await this.bannerRepo.delete(id);
    await this.redis.del('home:v1');
    if (found) {
      await this.adminNotifications.notify({
        type: 'BANNER_DELETED',
        severity: 'warning',
        title: 'تم حذف بانر',
        body: (found as any).title || (found as any).title_ar || 'بانر',
        resourceType: 'banner',
        resourceId: found.id,
      });
    }
    return res;
  }

  // Offer
  listOffers(filter?: { branchId?: string }) {
    const where: any = {};
    if (filter?.branchId) where.branchId = filter.branchId;
    return this.offerRepo.find({ where, order: { createdAt: 'DESC' } as any });
  }
  async listOffersByBranch(branchId: string) {
    return this.listOffers({ branchId });
  }
  async createOffer(dto: Partial<Offer> & { branchIds?: string[] }) {
    const { branchIds, ...data } = dto;
    const targets = resolveBranchTargets(dto);

    // One independent copy per branch; all or nothing (halls are merged into branches)
    const saved = await this.offerRepo.manager.transaction(async (manager) => {
      const rows: Offer[] = [];
      for (const branchId of targets) {
        rows.push(
          await manager.save(this.offerRepo.create({ ...data, branchId })),
        );
      }
      return rows;
    });
    await this.redis.del('home:v1');
    for (const offer of saved) {
      await this.adminNotifications.notify({
        type: 'OFFER_CREATED',
        severity: 'success',
        title: 'عرض جديد',
        body: offer.title || 'عرض',
        branchId: offer.branchId || null,
        resourceType: 'offer',
        resourceId: offer.id,
        data: {
          discountType: offer.discountType,
          discountValue: offer.discountValue,
        },
      });
    }
    return branchIds ? saved : saved[0];
  }
  async updateOffer(
    id: string,
    dto: Partial<Offer> & { branchIds?: string[] },
  ) {
    // Edits stay per branch; branchIds only applies to create
    const data = { ...dto };
    delete data.branchIds;
    // Update offer (halls are now merged into branches, no need for hallId)
    const res = await this.offerRepo.update(id, data as any);
    await this.redis.del('home:v1');
    return res;
  }
  async deleteOffer(id: string) {
    const found = await this.offerRepo.findOne({ where: { id } });
    const res = await this.offerRepo.delete(id);
    await this.redis.del('home:v1');
    if (found) {
      await this.adminNotifications.notify({
        type: 'OFFER_DELETED',
        severity: 'warning',
        title: 'تم حذف عرض',
        body: found.title || 'عرض',
        branchId: found.branchId || null,
        resourceType: 'offer',
        resourceId: found.id,
      });
    }
    return res;
  }

  // Activity
  listActivities() {
    return this.activityRepo.find({ order: { createdAt: 'DESC' } as any });
  }

  async createActivity(dto: Partial<Activity>) {
    // Validate: must have either imageUrl or videoUrl, but not both
    if (!dto.imageUrl && !dto.videoUrl) {
      throw new BadRequestException(
        'Either imageUrl or videoUrl must be provided',
      );
    }
    if (dto.imageUrl && dto.videoUrl) {
      throw new BadRequestException('Cannot have both imageUrl and videoUrl');
    }

    // Validate URL format if videoUrl is provided (accepts both YouTube and Cloudinary URLs)
    if (dto.videoUrl) {
      try {
        const url = new URL(dto.videoUrl);
        if (!['http:', 'https:'].includes(url.protocol)) {
          throw new BadRequestException('Invalid video URL format');
        }
      } catch {
        throw new BadRequestException('Invalid video URL format');
      }
    }

    // Validate videoCoverUrl format if provided (only allowed with videoUrl)
    if (dto.videoCoverUrl && !dto.videoUrl) {
      throw new BadRequestException(
        'videoCoverUrl can only be set when videoUrl is provided',
      );
    }
    if (dto.videoCoverUrl) {
      try {
        const url = new URL(dto.videoCoverUrl);
        if (!['http:', 'https:'].includes(url.protocol)) {
          throw new BadRequestException('Invalid video cover URL format');
        }
      } catch {
        throw new BadRequestException('Invalid video cover URL format');
      }
    }

    const entity = this.activityRepo.create(dto);
    const saved = await this.activityRepo.save(entity);
    await this.redis.del('home:v1');
    return saved;
  }

  async updateActivity(id: string, dto: Partial<Activity>) {
    // Validate: if both are being set, ensure only one is provided
    if (dto.imageUrl !== undefined && dto.videoUrl !== undefined) {
      if (dto.imageUrl && dto.videoUrl) {
        throw new BadRequestException('Cannot have both imageUrl and videoUrl');
      }
      if (!dto.imageUrl && !dto.videoUrl) {
        throw new BadRequestException(
          'Either imageUrl or videoUrl must be provided',
        );
      }
    }

    // Validate URL format if videoUrl is provided (accepts both YouTube and Cloudinary URLs)
    if (dto.videoUrl) {
      try {
        const url = new URL(dto.videoUrl);
        if (!['http:', 'https:'].includes(url.protocol)) {
          throw new BadRequestException('Invalid video URL format');
        }
      } catch {
        throw new BadRequestException('Invalid video URL format');
      }
    }

    // Validate videoCoverUrl format if provided (only allowed with videoUrl)
    if (dto.videoCoverUrl !== undefined) {
      // Check if videoUrl exists in current entity or in dto
      const currentActivity = await this.activityRepo.findOne({
        where: { id } as any,
      });
      const hasVideoUrl = dto.videoUrl || currentActivity?.videoUrl;

      if (dto.videoCoverUrl && !hasVideoUrl) {
        throw new BadRequestException(
          'videoCoverUrl can only be set when videoUrl is provided',
        );
      }

      if (dto.videoCoverUrl) {
        try {
          const url = new URL(dto.videoCoverUrl);
          if (!['http:', 'https:'].includes(url.protocol)) {
            throw new BadRequestException('Invalid video cover URL format');
          }
        } catch {
          throw new BadRequestException('Invalid video cover URL format');
        }
      }
    }

    const res = await this.activityRepo.update(id, dto);
    await this.redis.del('home:v1');
    return res;
  }

  async deleteActivity(id: string) {
    const res = await this.activityRepo.delete(id);
    await this.redis.del('home:v1');
    return res;
  }

  // Organizing Branch
  listOrganizingBranches() {
    return this.organizingBranchRepo.find({
      order: { createdAt: 'DESC' } as any,
    });
  }

  async createOrganizingBranch(dto: Partial<OrganizingBranch>) {
    // Validate: must have either imageUrl or videoUrl, but not both
    if (!dto.imageUrl && !dto.videoUrl) {
      throw new BadRequestException(
        'Either imageUrl or videoUrl must be provided',
      );
    }
    if (dto.imageUrl && dto.videoUrl) {
      throw new BadRequestException('Cannot have both imageUrl and videoUrl');
    }

    // Validate URL format if videoUrl is provided (accepts both YouTube and Cloudinary URLs)
    if (dto.videoUrl) {
      try {
        const url = new URL(dto.videoUrl);
        if (!['http:', 'https:'].includes(url.protocol)) {
          throw new BadRequestException('Invalid video URL format');
        }
      } catch {
        throw new BadRequestException('Invalid video URL format');
      }
    }

    // Validate videoCoverUrl format if provided (only allowed with videoUrl)
    if (dto.videoCoverUrl && !dto.videoUrl) {
      throw new BadRequestException(
        'videoCoverUrl can only be set when videoUrl is provided',
      );
    }
    if (dto.videoCoverUrl) {
      try {
        const url = new URL(dto.videoCoverUrl);
        if (!['http:', 'https:'].includes(url.protocol)) {
          throw new BadRequestException('Invalid video cover URL format');
        }
      } catch {
        throw new BadRequestException('Invalid video cover URL format');
      }
    }

    const entity = this.organizingBranchRepo.create(dto);
    const saved = await this.organizingBranchRepo.save(entity);
    await this.redis.del('home:v1');
    return saved;
  }

  async updateOrganizingBranch(id: string, dto: Partial<OrganizingBranch>) {
    // Validate: if both are being set, ensure only one is provided
    if (dto.imageUrl !== undefined && dto.videoUrl !== undefined) {
      if (dto.imageUrl && dto.videoUrl) {
        throw new BadRequestException('Cannot have both imageUrl and videoUrl');
      }
      if (!dto.imageUrl && !dto.videoUrl) {
        throw new BadRequestException(
          'Either imageUrl or videoUrl must be provided',
        );
      }
    }

    // Validate URL format if videoUrl is provided (accepts both YouTube and Cloudinary URLs)
    if (dto.videoUrl) {
      try {
        const url = new URL(dto.videoUrl);
        if (!['http:', 'https:'].includes(url.protocol)) {
          throw new BadRequestException('Invalid video URL format');
        }
      } catch {
        throw new BadRequestException('Invalid video URL format');
      }
    }

    // Validate videoCoverUrl format if provided (only allowed with videoUrl)
    if (dto.videoCoverUrl !== undefined) {
      // Check if videoUrl exists in current entity or in dto
      const currentOrganizingBranch = await this.organizingBranchRepo.findOne({
        where: { id } as any,
      });
      const hasVideoUrl = dto.videoUrl || currentOrganizingBranch?.videoUrl;

      if (dto.videoCoverUrl && !hasVideoUrl) {
        throw new BadRequestException(
          'videoCoverUrl can only be set when videoUrl is provided',
        );
      }

      if (dto.videoCoverUrl) {
        try {
          const url = new URL(dto.videoCoverUrl);
          if (!['http:', 'https:'].includes(url.protocol)) {
            throw new BadRequestException('Invalid video cover URL format');
          }
        } catch {
          throw new BadRequestException('Invalid video cover URL format');
        }
      }
    }

    const res = await this.organizingBranchRepo.update(id, dto);
    await this.redis.del('home:v1');
    return res;
  }

  async deleteOrganizingBranch(id: string) {
    const res = await this.organizingBranchRepo.delete(id);
    await this.redis.del('home:v1');
    return res;
  }

  // Intro Video
  listIntroVideos() {
    return this.introVideoRepo.find({ order: { createdAt: 'DESC' } as any });
  }

  async createIntroVideo(dto: Partial<IntroVideo>) {
    if (!dto.videoUrl) {
      throw new BadRequestException('videoUrl is required');
    }

    // Validate URL format
    try {
      const url = new URL(dto.videoUrl);
      if (!['http:', 'https:'].includes(url.protocol)) {
        throw new BadRequestException('Invalid video URL format');
      }
    } catch {
      throw new BadRequestException('Invalid video URL format');
    }

    if (dto.videoCoverUrl) {
      try {
        const url = new URL(dto.videoCoverUrl);
        if (!['http:', 'https:'].includes(url.protocol)) {
          throw new BadRequestException('Invalid video cover URL format');
        }
      } catch {
        throw new BadRequestException('Invalid video cover URL format');
      }
    }

    const entity = this.introVideoRepo.create({
      videoUrl: dto.videoUrl,
      videoCoverUrl: dto.videoCoverUrl ?? null,
      isActive: dto.isActive ?? true,
    });
    const saved = await this.introVideoRepo.save(entity);
    await this.redis.del('home:v1');
    return saved;
  }

  async updateIntroVideo(id: string, dto: Partial<IntroVideo>) {
    if (dto.videoUrl) {
      try {
        const url = new URL(dto.videoUrl);
        if (!['http:', 'https:'].includes(url.protocol)) {
          throw new BadRequestException('Invalid video URL format');
        }
      } catch {
        throw new BadRequestException('Invalid video URL format');
      }
    }

    if (dto.videoCoverUrl !== undefined) {
      const current = await this.introVideoRepo.findOne({
        where: { id } as any,
      });
      const hasVideo = dto.videoUrl || current?.videoUrl;
      if (dto.videoCoverUrl && !hasVideo) {
        throw new BadRequestException(
          'videoCoverUrl can only be set when videoUrl is provided',
        );
      }
      if (dto.videoCoverUrl) {
        try {
          const url = new URL(dto.videoCoverUrl);
          if (!['http:', 'https:'].includes(url.protocol)) {
            throw new BadRequestException('Invalid video cover URL format');
          }
        } catch {
          throw new BadRequestException('Invalid video cover URL format');
        }
      }
    }

    const res = await this.introVideoRepo.update(id, dto);
    await this.redis.del('home:v1');
    return res;
  }

  async deleteIntroVideo(id: string) {
    const res = await this.introVideoRepo.delete(id);
    await this.redis.del('home:v1');
    return res;
  }
}
