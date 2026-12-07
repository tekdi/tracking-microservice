import { Module } from '@nestjs/common';
import { UserCertificateController } from './user_certificate.contoller';
import { UserCertificateService } from './user_certificate.service.';

import { TypeOrmModule } from '@nestjs/typeorm';
import { UserCourseCertificate } from '../certificate/entities/user_course_certificate';
import { KafkaModule } from 'src/kafka/kafka.module';
@Module({
  imports: [TypeOrmModule.forFeature([UserCourseCertificate]), KafkaModule],
  controllers: [UserCertificateController],
  providers: [UserCertificateService],
})
export class UserCertificateModule {}
