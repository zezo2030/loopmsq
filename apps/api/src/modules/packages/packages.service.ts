import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EventPackage } from '../../database/entities/event-package.entity';
import { isPackageBookable, packagePrice } from './event-package.util';

@Injectable()
export class PackagesService {
  constructor(
    @InjectRepository(EventPackage)
    private readonly repo: Repository<EventPackage>,
  ) {}

  list(filters?: { branchId?: string; eventType?: string }) {
    const where: any = {};
    if (filters?.branchId) where.branchId = filters.branchId;
    if (filters?.eventType) where.eventType = filters.eventType;
    return this.repo.find({ where, order: { createdAt: 'DESC' } as any });
  }

  create(dto: Partial<EventPackage>) {
    this.assertLimits(dto);
    const entity = this.repo.create(dto);
    return this.repo.save(entity);
  }

  async update(id: string, dto: Partial<EventPackage>) {
    const pkg = await this.repo.findOne({ where: { id } });
    if (!pkg) throw new NotFoundException('Package not found');
    this.assertLimits({ ...pkg, ...dto });
    return this.repo.update(id, dto);
  }

  remove(id: string) {
    return this.repo.delete(id);
  }

  /** Packages a customer can pick at [branchId] now, cheapest first. */
  async listBookable(branchId?: string) {
    const rows = await this.repo.find({
      where: { isActive: true },
      order: { basePrice: 'ASC' },
    });
    const now = new Date();
    return rows.filter((p) => isPackageBookable(p, { branchId, now }));
  }

  async getBookable(id: string, branchId: string, eventType: string) {
    const pkg = (await this.listBookable(branchId)).find(
      (p) =>
        p.id === id && (p.eventType === 'all' || p.eventType === eventType),
    );
    if (!pkg) {
      throw new BadRequestException(
        'البكج المختار لم يعد متاحاً، يرجى اختيار بكج آخر',
      );
    }
    return pkg;
  }

  async preview(packageId: string, persons: number) {
    const pkg = await this.repo.findOne({ where: { id: packageId } });
    if (!pkg) return { valid: false, reason: 'NOT_FOUND' };
    if (!pkg.isActive) return { valid: false, reason: 'INACTIVE' };
    if (!isPackageBookable(pkg, { now: new Date() }))
      return { valid: false, reason: 'OUT_OF_SCHEDULE' };
    if (pkg.maxPersons && persons > pkg.maxPersons)
      return { valid: false, reason: 'MAX_PERSONS' };
    return { valid: true, total: packagePrice(pkg, persons) };
  }

  private assertLimits(p: Partial<EventPackage>) {
    if (p.maxPersons && p.maxPersons < Number(p.includedPersons ?? 0)) {
      throw new BadRequestException(
        'الحد الأقصى للأطفال يجب ألا يقل عن العدد المشمول في البكج',
      );
    }
  }
}
