import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards, ConflictException, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AccountStatus, AttendanceStatus, EnrollmentStatus, Prisma, Role } from '@prisma/client';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsEmail, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import * as argon2 from 'argon2';
import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { pageQuery } from '../common/pagination';
import { PrismaService } from '../prisma/prisma.module';
import { assertApiAssignableRole, assertRoleUpdateAllowed } from './user-role-policy';

class AccountProvisioningDto {
 /** PROFILE = academic profile only (no login account). CREATE = local-dev password account. LINK = existing user. */
 @IsIn(['CREATE','LINK','PROFILE']) accountMode!: 'CREATE'|'LINK'|'PROFILE';
 @ValidateIf(dto=>dto.accountMode==='CREATE' || (dto.accountMode==='PROFILE' && Boolean(dto.email))) @IsEmail() email?:string;
 @ValidateIf(dto=>dto.accountMode==='CREATE') @IsString() @MinLength(14) @MaxLength(128) initialPassword?:string;
 @ValidateIf(dto=>dto.accountMode==='LINK') @IsUUID() userId?:string;
}
class StudentDto extends AccountProvisioningDto { @IsString() @MinLength(2) @MaxLength(64) studentNumber!:string; @IsString() @MinLength(2) @MaxLength(160) name!:string; @IsUUID() departmentId!:string; @IsInt() @Min(1900) @Max(2200) enrollmentYear!:number; }
class StudentUpdateDto { @IsOptional() @IsString() @MinLength(2) @MaxLength(64) studentNumber?:string; @ValidateIf((_o,value)=>value!==undefined) @IsString() @MinLength(2) @MaxLength(160) name?:string; @ValidateIf((_o,value)=>value!==undefined) @IsEmail() email?:string; @IsOptional() @IsUUID() departmentId?:string; @IsOptional() @IsInt() @Min(1900) @Max(2200) enrollmentYear?:number; }
class TeacherDto extends AccountProvisioningDto { @IsString() @MinLength(2) @MaxLength(64) employeeNumber!:string; @IsString() @MinLength(2) @MaxLength(160) name!:string; @IsUUID() departmentId!:string; }
class TeacherUpdateDto { @IsOptional() @IsString() @MinLength(2) @MaxLength(64) employeeNumber?:string; @ValidateIf((_o,value)=>value!==undefined) @IsString() @MinLength(2) @MaxLength(160) name?:string; @ValidateIf((_o,value)=>value!==undefined) @IsEmail() email?:string; @IsOptional() @IsUUID() departmentId?:string; }
class DepartmentDto { @IsString() @MinLength(2) @MaxLength(16) code!:string; @IsString() @MinLength(2) @MaxLength(120) name!:string; @IsOptional() @IsUUID() headTeacherId?:string; }
class DepartmentUpdateDto { @IsOptional() @IsString() @MinLength(2) @MaxLength(16) code?:string; @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?:string; @IsOptional() @IsUUID() headTeacherId?:string; }
class CourseDto { @IsString() @MinLength(2) @MaxLength(32) code!:string; @IsString() @MinLength(2) @MaxLength(160) name!:string; @IsUUID() departmentId!:string; @IsNumber() @Min(0.01) @Max(100) credits!:number; }
class CourseUpdateDto { @IsOptional() @IsString() @MinLength(2) @MaxLength(32) code?:string; @IsOptional() @IsString() @MinLength(2) @MaxLength(160) name?:string; @IsOptional() @IsUUID() departmentId?:string; @IsOptional() @IsNumber() @Min(0.01) @Max(100) credits?:number; }
class OfferingDto { @IsUUID() courseId!:string; @IsUUID() termId!:string; @IsOptional() @IsUUID() teacherId?:string; @IsOptional() @IsString() @MaxLength(32) section?:string; }
class OfferingUpdateDto { @IsOptional() @IsUUID() courseId?:string; @IsOptional() @IsUUID() termId?:string; @IsOptional() @IsUUID() teacherId?:string; @IsOptional() @IsString() @MaxLength(32) section?:string; }
class EnrollDto { @IsUUID() studentId!:string; }
class AttendanceDto { @IsUUID() studentId!:string; @IsUUID() offeringId!:string; @IsDateString() sessionDate!:string; @IsEnum(AttendanceStatus) status!:AttendanceStatus; }
class AssessmentDto { @IsUUID() offeringId!:string; @IsString() @MinLength(1) @MaxLength(120) name!:string; @IsString() @MinLength(1) @MaxLength(40) kind!:string; @IsNumber() @Min(0.01) maxScore!:number; @IsOptional() @IsNumber() @Min(0) @Max(100) weight?:number; @IsOptional() @IsDateString() dueAt?:string; }
class ScoreDto { @IsUUID() studentId!:string; @IsNumber() @Min(0) score!:number; }
class ScoresDto { @IsUUID() assessmentId!:string; @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({each:true}) @Type(()=>ScoreDto) scores!:ScoreDto[]; }
class UserDto { @IsEmail() email!:string; @IsString() @MinLength(2) @MaxLength(160) name!:string; @IsIn([Role.STUDENT, Role.TEACHER], { message: 'Only STUDENT or TEACHER accounts can be created through this API' }) role!:Role; @IsString() @MinLength(14) @MaxLength(128) initialPassword!:string; }
class UserUpdateDto { @IsOptional() @IsString() @MinLength(2) @MaxLength(160) name?:string; @IsOptional() @IsEnum(Role) role?:Role; @IsOptional() @IsEnum(AccountStatus) status?:AccountStatus; }

@ApiTags('institution') @UseGuards(JwtAuthGuard) @Controller()
export class InstitutionController {
 constructor(private prisma:PrismaService){}
 @Roles(Role.ADMIN) @Get('users/linkable') async linkableUsers(@Query('role') role?:string){if(role!=='STUDENT'&&role!=='TEACHER')throw new BadRequestException('role must be STUDENT or TEACHER');return{data:await this.prisma.user.findMany({where:{role,status:'ACTIVE',student:{is:null},teacher:{is:null}},select:{id:true,email:true,name:true,role:true,status:true},orderBy:{name:'asc'}})};}
 @Roles(Role.ADMIN) @Post('students') async createStudent(@Body() dto:StudentDto){
  if(dto.accountMode==='CREATE'&&process.env.NODE_ENV==='production')throw new ForbiddenException('Password-based account setup is disabled in production; create a profile without an account, or link an existing active Student account');
  if(dto.accountMode==='CREATE'&&dto.userId)throw new BadRequestException('Do not provide userId when creating a new account');
  if(dto.accountMode==='LINK'&&(dto.initialPassword!==undefined||dto.email!==undefined))throw new BadRequestException('When linking an account, provide only userId; the profile email comes from that account');
  if(dto.accountMode==='PROFILE'&&dto.userId)throw new BadRequestException('Do not provide userId when creating a profile without an account');
  if(dto.accountMode==='PROFILE'&&dto.initialPassword!==undefined)throw new BadRequestException('Do not provide a password when creating a profile without an account');
  if(dto.accountMode==='PROFILE'){
   const profileEmail=dto.email?.trim().toLowerCase()||null;
   try{return{data:await this.prisma.student.create({data:{studentNumber:dto.studentNumber,name:dto.name,email:profileEmail,departmentId:dto.departmentId,enrollmentYear:dto.enrollmentYear},include:{user:{select:{id:true,email:true,name:true,role:true,status:true}}}})};}catch(error){return this.mapUniqueConflict(error);}
  }
  const email=dto.accountMode==='CREATE'?dto.email?.trim().toLowerCase():undefined;
  const passwordHash=dto.accountMode==='CREATE'?await this.initialPasswordHash(dto.initialPassword):undefined;
  try{return{data:await this.prisma.$transaction(async tx=>{const user=await this.resolveProfileAccount(tx,dto.accountMode,Role.STUDENT,dto.name,email,dto.userId,passwordHash);return tx.student.create({data:{studentNumber:dto.studentNumber,name:dto.name,email:user.email,departmentId:dto.departmentId,enrollmentYear:dto.enrollmentYear,userId:user.id},include:{user:{select:{id:true,email:true,name:true,role:true,status:true}}}});})};}catch(error){return this.mapUniqueConflict(error);}
 }
 @Roles(Role.ADMIN) @Patch('students/:id') async patchStudent(@Param('id') id:string,@Body() dto:StudentUpdateDto){
  try{return{data:await this.prisma.$transaction(async tx=>{const current=await tx.student.findUnique({where:{id},select:{userId:true}});if(!current)throw new NotFoundException('Student profile not found');const data={...dto,...(dto.email!==undefined?{email:dto.email.trim().toLowerCase()}: {})};const profile=await tx.student.update({where:{id},data});if(current.userId&&(dto.name!==undefined||dto.email!==undefined))await tx.user.update({where:{id:current.userId},data:{...(dto.name!==undefined?{name:dto.name}:{}),...(dto.email!==undefined?{email:dto.email.trim().toLowerCase()}:{})}});return profile;})};}catch(error){return this.mapUniqueConflict(error);}
 }
 @Roles(Role.ADMIN) @Delete('students/:id') async deactivateStudent(@Param('id') id:string){return{data:await this.prisma.$transaction(async tx=>{const profile=await tx.student.update({where:{id},data:{status:'INACTIVE'}});if(profile.userId)await tx.user.update({where:{id:profile.userId},data:{status:'INACTIVE'}});return profile;})};}
 @Roles(Role.ADMIN) @Post('students/:id/reactivate') async reactivateStudent(@Param('id') id:string){return{data:await this.prisma.$transaction(async tx=>{const current=await tx.student.findUnique({where:{id},select:{id:true,status:true,userId:true}});if(!current)throw new NotFoundException('Student profile not found');if(current.status==='ACTIVE')throw new ConflictException('Student profile is already active');const profile=await tx.student.update({where:{id},data:{status:'ACTIVE'}});if(current.userId)await tx.user.update({where:{id:current.userId},data:{status:'ACTIVE'}});return profile;})};}
 @Roles(Role.ADMIN) @Post('students/:id/link-account') async linkStudentAccount(@Param('id') id:string,@Body() dto:AccountProvisioningDto){
  if(dto.accountMode==='PROFILE')throw new BadRequestException('PROFILE mode cannot be used when linking an account; use CREATE or LINK');
  if(dto.accountMode==='CREATE'&&process.env.NODE_ENV==='production')throw new ForbiddenException('Password-based account setup is disabled in production; link an existing active Student account instead');
  if(dto.accountMode==='CREATE'&&dto.userId)throw new BadRequestException('Do not provide userId when creating a new account');
  if(dto.accountMode==='LINK'&&(dto.initialPassword!==undefined||dto.email!==undefined))throw new BadRequestException('When linking an account, provide only userId; the profile email comes from that account');
  const email=dto.accountMode==='CREATE'?dto.email?.trim().toLowerCase():undefined;const passwordHash=dto.accountMode==='CREATE'?await this.initialPasswordHash(dto.initialPassword):undefined;
  try{return{data:await this.prisma.$transaction(async tx=>{const profile=await tx.student.findUnique({where:{id},select:{id:true,userId:true,name:true,email:true,status:true}});if(!profile)throw new NotFoundException('Student profile not found');if(profile.status!==AccountStatus.ACTIVE)throw new ConflictException('Only active profiles can be linked');if(profile.userId)throw new ConflictException('Student profile is already linked to an account');const user=await this.resolveProfileAccount(tx,dto.accountMode,Role.STUDENT,profile.name,email,dto.userId,passwordHash);return tx.student.update({where:{id},data:{userId:user.id,email:user.email},include:{user:{select:{id:true,email:true,name:true,role:true,status:true}}}});})};}catch(error){return this.mapUniqueConflict(error);}
 }
 @Roles(Role.ADMIN) @Get('teachers') async teachers(@Query('page') p?:string,@Query('pageSize') s?:string,@Query('q') q?:string){const pg=pageQuery(p,s);const where=q?{OR:[{name:{contains:q,mode:'insensitive' as const}},{employeeNumber:{contains:q,mode:'insensitive' as const}}]}:{};const [data,total]=await this.prisma.$transaction([this.prisma.teacher.findMany({where,include:{department:true,user:{select:{id:true,email:true,status:true}}},orderBy:{name:'asc'},skip:pg.skip,take:pg.pageSize}),this.prisma.teacher.count({where})]);return{data,meta:{page:pg.page,pageSize:pg.pageSize,total,totalPages:Math.ceil(total/pg.pageSize)}};}
 @Roles(Role.ADMIN) @Post('teachers') async createTeacher(@Body() dto:TeacherDto){
  if(dto.accountMode==='CREATE'&&process.env.NODE_ENV==='production')throw new ForbiddenException('Password-based account setup is disabled in production; create a profile without an account, or link an existing active Teacher account');
  if(dto.accountMode==='CREATE'&&dto.userId)throw new BadRequestException('Do not provide userId when creating a new account');
  if(dto.accountMode==='LINK'&&(dto.initialPassword!==undefined||dto.email!==undefined))throw new BadRequestException('When linking an account, provide only userId; the profile email comes from that account');
  if(dto.accountMode==='PROFILE'&&dto.userId)throw new BadRequestException('Do not provide userId when creating a profile without an account');
  if(dto.accountMode==='PROFILE'&&dto.initialPassword!==undefined)throw new BadRequestException('Do not provide a password when creating a profile without an account');
  if(dto.accountMode==='PROFILE'){
   const profileEmail=dto.email?.trim().toLowerCase()||null;
   try{return{data:await this.prisma.teacher.create({data:{employeeNumber:dto.employeeNumber,name:dto.name,email:profileEmail,departmentId:dto.departmentId},include:{user:{select:{id:true,email:true,name:true,role:true,status:true}}}})};}catch(error){return this.mapUniqueConflict(error);}
  }
  const email=dto.accountMode==='CREATE'?dto.email?.trim().toLowerCase():undefined;
  const passwordHash=dto.accountMode==='CREATE'?await this.initialPasswordHash(dto.initialPassword):undefined;
  try{return{data:await this.prisma.$transaction(async tx=>{const user=await this.resolveProfileAccount(tx,dto.accountMode,Role.TEACHER,dto.name,email,dto.userId,passwordHash);return tx.teacher.create({data:{employeeNumber:dto.employeeNumber,name:dto.name,email:user.email,departmentId:dto.departmentId,userId:user.id},include:{user:{select:{id:true,email:true,name:true,role:true,status:true}}}});})};}catch(error){return this.mapUniqueConflict(error);}
 }
 @Roles(Role.ADMIN) @Patch('teachers/:id') async patchTeacher(@Param('id') id:string,@Body() dto:TeacherUpdateDto){
  try{return{data:await this.prisma.$transaction(async tx=>{const current=await tx.teacher.findUnique({where:{id},select:{userId:true}});if(!current)throw new NotFoundException('Teacher profile not found');const data={...dto,...(dto.email!==undefined?{email:dto.email.trim().toLowerCase()}: {})};const profile=await tx.teacher.update({where:{id},data});if(current.userId&&(dto.name!==undefined||dto.email!==undefined))await tx.user.update({where:{id:current.userId},data:{...(dto.name!==undefined?{name:dto.name}:{}),...(dto.email!==undefined?{email:dto.email.trim().toLowerCase()}:{})}});return profile;})};}catch(error){return this.mapUniqueConflict(error);}
 }
 @Roles(Role.ADMIN) @Delete('teachers/:id') async deactivateTeacher(@Param('id') id:string){const assigned=await this.prisma.courseOffering.count({where:{teacherId:id}});if(assigned)throw new ConflictException('Reassign course offerings before deactivating this teacher');return{data:await this.prisma.$transaction(async tx=>{const profile=await tx.teacher.update({where:{id},data:{status:'INACTIVE'}});if(profile.userId)await tx.user.update({where:{id:profile.userId},data:{status:'INACTIVE'}});return profile;})};}
 @Roles(Role.ADMIN) @Post('teachers/:id/link-account') async linkTeacherAccount(@Param('id') id:string,@Body() dto:AccountProvisioningDto){
  if(dto.accountMode==='PROFILE')throw new BadRequestException('PROFILE mode cannot be used when linking an account; use CREATE or LINK');
  if(dto.accountMode==='CREATE'&&process.env.NODE_ENV==='production')throw new ForbiddenException('Password-based account setup is disabled in production; link an existing active Teacher account instead');
  if(dto.accountMode==='CREATE'&&dto.userId)throw new BadRequestException('Do not provide userId when creating a new account');
  if(dto.accountMode==='LINK'&&(dto.initialPassword!==undefined||dto.email!==undefined))throw new BadRequestException('When linking an account, provide only userId; the profile email comes from that account');
  const email=dto.accountMode==='CREATE'?dto.email?.trim().toLowerCase():undefined;const passwordHash=dto.accountMode==='CREATE'?await this.initialPasswordHash(dto.initialPassword):undefined;
  try{return{data:await this.prisma.$transaction(async tx=>{const profile=await tx.teacher.findUnique({where:{id},select:{id:true,userId:true,name:true,email:true,status:true}});if(!profile)throw new NotFoundException('Teacher profile not found');if(profile.status!==AccountStatus.ACTIVE)throw new ConflictException('Only active profiles can be linked');if(profile.userId)throw new ConflictException('Teacher profile is already linked to an account');const user=await this.resolveProfileAccount(tx,dto.accountMode,Role.TEACHER,profile.name,email,dto.userId,passwordHash);return tx.teacher.update({where:{id},data:{userId:user.id,email:user.email},include:{user:{select:{id:true,email:true,name:true,role:true,status:true}}}});})};}catch(error){return this.mapUniqueConflict(error);}
 }
 @Roles(Role.ADMIN) @Post('departments') async createDepartment(@Body() dto:DepartmentDto){return{data:await this.prisma.department.create({data:dto})};}
 @Roles(Role.ADMIN) @Patch('departments/:id') async patchDepartment(@Param('id') id:string,@Body() dto:DepartmentUpdateDto){return{data:await this.prisma.department.update({where:{id},data:dto})};}
 @Roles(Role.ADMIN) @Delete('departments/:id') async deleteDepartment(@Param('id') id:string){const [students,teachers,courses]=await Promise.all([this.prisma.student.count({where:{departmentId:id}}),this.prisma.teacher.count({where:{departmentId:id}}),this.prisma.course.count({where:{departmentId:id}})]);if(students+teachers+courses)throw new ConflictException('Move or deactivate related records before deleting this department');return{data:await this.prisma.department.delete({where:{id}})};}
 @Roles(Role.ADMIN) @Post('courses') async createCourse(@Body() dto:CourseDto){return{data:await this.prisma.course.create({data:{...dto,credits:dto.credits}})};}
 @Roles(Role.ADMIN) @Patch('courses/:id') async patchCourse(@Param('id') id:string,@Body() dto:CourseUpdateDto){return{data:await this.prisma.course.update({where:{id},data:dto})};}
 @Roles(Role.ADMIN) @Delete('courses/:id') async archiveCourse(@Param('id') id:string){return{data:await this.prisma.course.update({where:{id},data:{active:false}})};}
 @Roles(Role.ADMIN) @Post('offerings') async createOffering(@Body() dto:OfferingDto){
  await this.assertOfferingRelations(dto.courseId,dto.termId,dto.teacherId);
  try{return{data:await this.prisma.courseOffering.create({data:{courseId:dto.courseId,termId:dto.termId,teacherId:dto.teacherId??null,section:dto.section??'A'}})};}
  catch(error){return this.mapOfferingConflict(error);}
 }
 @Roles(Role.ADMIN) @Patch('offerings/:id') async patchOffering(@Param('id') id:string,@Body() dto:OfferingUpdateDto){
  const current=await this.prisma.courseOffering.findUnique({where:{id}});
  if(!current)throw new NotFoundException('Course offering not found');
  await this.assertOfferingRelations(dto.courseId??current.courseId,dto.termId??current.termId,dto.teacherId===undefined?current.teacherId??undefined:dto.teacherId??undefined);
  try{return{data:await this.prisma.courseOffering.update({where:{id},data:{...(dto.courseId!==undefined?{courseId:dto.courseId}:{}),...(dto.termId!==undefined?{termId:dto.termId}:{}),...(dto.teacherId!==undefined?{teacherId:dto.teacherId}:{}),...(dto.section!==undefined?{section:dto.section}:{})}})};}
  catch(error){return this.mapOfferingConflict(error);}
 }
 @Roles(Role.ADMIN,Role.TEACHER) @Get('offerings/:id/enrollments') async enrollments(@Param('id') id:string,@CurrentUser() actor:AuthUser){if(actor.role==='TEACHER'&&!await this.teacherHasOffering(actor.id,id))throw new ForbiddenException('Offering is not assigned to this teacher');return{data:await this.prisma.enrollment.findMany({where:{offeringId:id},include:{student:{select:{id:true,studentNumber:true,name:true}},offering:{select:{id:true,termId:true}}}})};}
 @Roles(Role.ADMIN,Role.TEACHER) @Get('offerings/:id/assessments') async assessments(@Param('id') id:string,@CurrentUser() actor:AuthUser){if(actor.role==='TEACHER'&&!await this.teacherHasOffering(actor.id,id))throw new ForbiddenException('Offering is not assigned to this teacher');return{data:await this.prisma.assessment.findMany({where:{offeringId:id},include:{_count:{select:{scores:true}}},orderBy:{dueAt:'asc'}})};}
 @Roles(Role.ADMIN,Role.TEACHER) @Get('assessments/:id/scores') async assessmentScores(@Param('id') id:string,@CurrentUser() actor:AuthUser){const assessment=await this.prisma.assessment.findUnique({where:{id},include:{offering:true}});if(!assessment)throw new NotFoundException('Assessment not found');if(actor.role==='TEACHER'&&!await this.teacherHasOffering(actor.id,assessment.offeringId))throw new ForbiddenException('Offering is not assigned to this teacher');return{data:await this.prisma.assessmentScore.findMany({where:{assessmentId:id},include:{student:{select:{id:true,studentNumber:true,name:true}}},orderBy:{student:{name:'asc'}}})};}
 @Roles(Role.ADMIN) @Post('offerings/:id/enrollments') async enroll(@Param('id') id:string,@Body() dto:EnrollDto){
  const offering=await this.prisma.courseOffering.findUnique({where:{id},select:{id:true}});
  if(!offering)throw new NotFoundException('Course offering not found');
  const student=await this.prisma.student.findUnique({where:{id:dto.studentId},select:{id:true,status:true}});
  if(!student)throw new NotFoundException('Student profile not found');
  if(student.status!=='ACTIVE')throw new ConflictException('Only active students can be enrolled');
  try{return{data:await this.prisma.enrollment.create({data:{offeringId:id,studentId:dto.studentId}})};}
  catch(error){if(typeof error==='object'&&error!==null&&'code'in error&&(error as {code?:unknown}).code==='P2002')throw new ConflictException('Student is already enrolled in this offering');throw error;}
 }
 @Roles(Role.ADMIN) @Delete('offerings/:id/enrollments/:studentId') async unenroll(@Param('id') id:string,@Param('studentId') studentId:string){const row=await this.prisma.enrollment.updateMany({where:{offeringId:id,studentId,status:'ENROLLED'},data:{status:EnrollmentStatus.WITHDRAWN}});if(!row.count)throw new NotFoundException('Active enrollment not found');return{data:{withdrawn:true}};}
 @Roles(Role.ADMIN,Role.TEACHER) @Post('attendance') async recordAttendance(@Body() dto:AttendanceDto,@CurrentUser() actor:AuthUser){await this.assertOffering(actor,dto.offeringId,dto.studentId);const teacher=actor.role==='TEACHER'?await this.prisma.teacher.findUnique({where:{userId:actor.id},select:{id:true}}):null;return{data:await this.prisma.attendanceRecord.upsert({where:{studentId_offeringId_sessionDate:{studentId:dto.studentId,offeringId:dto.offeringId,sessionDate:new Date(dto.sessionDate)}},create:{...dto,sessionDate:new Date(dto.sessionDate),recordedById:teacher?.id},update:{status:dto.status,recordedById:teacher?.id}})};}
 @Roles(Role.ADMIN,Role.TEACHER) @Get('attendance') async attendance(@CurrentUser() actor:AuthUser,@Query('offeringId') offeringId:string,@Query('studentId') studentId?:string){if(!offeringId)throw new ConflictException('offeringId is required');if(actor.role==='TEACHER'&&!await this.teacherHasOffering(actor.id,offeringId))throw new ForbiddenException('Offering is not assigned to this teacher');return{data:await this.prisma.attendanceRecord.findMany({where:{offeringId,...(studentId?{studentId}:{})},include:{student:{select:{id:true,studentNumber:true,name:true}}},orderBy:{sessionDate:'desc'}})};}
 @Roles(Role.ADMIN,Role.TEACHER) @Post('assessments') async createAssessment(@Body() dto:AssessmentDto,@CurrentUser() actor:AuthUser){if(actor.role==='TEACHER'&&!await this.teacherHasOffering(actor.id,dto.offeringId))throw new ForbiddenException('Offering is not assigned to this teacher');const teacher=actor.role==='TEACHER'?await this.prisma.teacher.findUnique({where:{userId:actor.id},select:{id:true}}):null;return{data:await this.prisma.assessment.create({data:{...dto,maxScore:dto.maxScore,weight:dto.weight??null,dueAt:dto.dueAt?new Date(dto.dueAt):null,createdById:teacher?.id}})};}
 @Roles(Role.ADMIN,Role.TEACHER) @Post('assessment-scores/batch') async saveScores(@Body() dto:ScoresDto,@CurrentUser() actor:AuthUser){const assessment=await this.prisma.assessment.findUnique({where:{id:dto.assessmentId},include:{offering:true}});if(!assessment)throw new NotFoundException('Assessment not found');if(actor.role==='TEACHER'&&!await this.teacherHasOffering(actor.id,assessment.offeringId))throw new ForbiddenException('Offering is not assigned to this teacher');const grader=actor.role==='TEACHER'?await this.prisma.teacher.findUnique({where:{userId:actor.id},select:{id:true}}):null;for(const row of dto.scores)if(row.score>Number(assessment.maxScore))throw new ConflictException('Score exceeds assessment maximum');const studentIds=[...new Set(dto.scores.map(row=>row.studentId))];const enrollmentCount=await this.prisma.enrollment.count({where:{offeringId:assessment.offeringId,status:'ENROLLED',studentId:{in:studentIds}}});if(enrollmentCount!==studentIds.length)throw new ConflictException('Every student must be actively enrolled in this offering');const data=await this.prisma.$transaction(dto.scores.map(row=>this.prisma.assessmentScore.upsert({where:{assessmentId_studentId:{assessmentId:dto.assessmentId,studentId:row.studentId}},create:{assessmentId:dto.assessmentId,studentId:row.studentId,score:row.score,gradedById:grader?.id},update:{score:row.score,gradedById:grader?.id}})));return{data};}
 @Roles(Role.ADMIN) @Post('users') async createUser(@Body() dto:UserDto){if(process.env.NODE_ENV==='production')throw new ForbiddenException('Password-based account setup is disabled in production; use an approved invitation flow');assertApiAssignableRole(dto.role);const email=dto.email.trim().toLowerCase();const passwordHash=await this.initialPasswordHash(dto.initialPassword);try{return{data:await this.prisma.user.create({data:{email,name:dto.name,role:dto.role,passwordHash},select:{id:true,email:true,name:true,role:true,status:true,createdAt:true}})};}catch(error){return this.mapUniqueConflict(error);}}
 @Roles(Role.ADMIN) @Patch('users/:id') async updateUser(@Param('id') id:string,@Body() dto:UserUpdateDto,@CurrentUser() actor:AuthUser){if(actor.id===id&&dto.status==='INACTIVE')throw new ConflictException('You cannot deactivate your own account');return{data:await this.prisma.$transaction(async tx=>{const current=await tx.user.findUnique({where:{id},select:{id:true,role:true,student:{select:{id:true}},teacher:{select:{id:true}}}});if(!current)throw new NotFoundException('User not found');assertRoleUpdateAllowed({actorId:actor.id,targetUserId:id,currentRole:current.role,nextRole:dto.role});if(dto.role&&current.student&&dto.role!==Role.STUDENT)throw new ConflictException('A linked Student account must keep the Student role');if(dto.role&&current.teacher&&dto.role!==Role.TEACHER)throw new ConflictException('A linked Teacher account must keep the Teacher role');const saved=await tx.user.update({where:{id},data:dto,select:{id:true,email:true,name:true,role:true,status:true,createdAt:true}});if(dto.status!==undefined){if(current.student)await tx.student.update({where:{id:current.student.id},data:{status:dto.status}});if(current.teacher)await tx.teacher.update({where:{id:current.teacher.id},data:{status:dto.status}});}return saved;})};}
 @Roles(Role.ADMIN) @Delete('users/:id') async deactivateUser(@Param('id') id:string,@CurrentUser() actor:AuthUser){if(actor.id===id)throw new ConflictException('You cannot deactivate your own account');return{data:await this.prisma.$transaction(async tx=>{const current=await tx.user.findUnique({where:{id},select:{id:true,student:{select:{id:true}},teacher:{select:{id:true}}}});if(!current)throw new NotFoundException('User not found');const saved=await tx.user.update({where:{id},data:{status:'INACTIVE'},select:{id:true,email:true,status:true}});if(current.student)await tx.student.update({where:{id:current.student.id},data:{status:'INACTIVE'}});if(current.teacher)await tx.teacher.update({where:{id:current.teacher.id},data:{status:'INACTIVE'}});return saved;})};}
 private async initialPasswordHash(password?:string){if(!password||password.length<14||password.length>128)throw new BadRequestException('A temporary setup password of 14 to 128 characters is required');return argon2.hash(password,{type:argon2.argon2id});}
 private async resolveProfileAccount(tx:Prisma.TransactionClient,mode:'CREATE'|'LINK'|'PROFILE',role:Role,name:string,email?:string,userId?:string,passwordHash?:string){
  if(mode==='PROFILE')throw new BadRequestException('PROFILE mode does not create a login account');
  if(mode==='CREATE'){if(!email||!passwordHash)throw new BadRequestException('Email and temporary setup password are required to create an account');return tx.user.create({data:{email,name,role,passwordHash},select:{id:true,email:true,name:true,role:true,status:true}});}
  if(!userId)throw new BadRequestException('userId is required when linking an existing account');
  const user=await tx.user.findUnique({where:{id:userId},select:{id:true,email:true,name:true,role:true,status:true,student:{select:{id:true}},teacher:{select:{id:true}}}});
  if(!user)throw new NotFoundException('Account not found');
  if(user.role!==role)throw new ConflictException(`Linked account must have the ${role} role`);
  if(user.status!==AccountStatus.ACTIVE)throw new ConflictException('Only active accounts can be linked');
  if(user.student||user.teacher)throw new ConflictException('This account is already linked to an academic profile');
  return{id:user.id,email:user.email,name:user.name,role:user.role,status:user.status};
 }
 private mapUniqueConflict(error:unknown):never{if(typeof error==='object'&&error!==null&&'code'in error&&(error as {code?:unknown}).code==='P2002')throw new ConflictException('Email, institutional identifier, or profile link already exists');throw error;}
 private mapOfferingConflict(error:unknown):never{if(typeof error==='object'&&error!==null&&'code'in error&&(error as {code?:unknown}).code==='P2002')throw new ConflictException('An offering for this course, term, and section already exists');throw error;}
 private async assertOfferingRelations(courseId:string,termId:string,teacherId?:string|null){
  const course=await this.prisma.course.findUnique({where:{id:courseId},select:{id:true,active:true}});
  if(!course)throw new BadRequestException('Course was not found');
  if(!course.active)throw new ConflictException('Archived courses cannot receive new or updated offerings');
  const term=await this.prisma.academicTerm.findUnique({where:{id:termId},select:{id:true}});
  if(!term)throw new BadRequestException('Academic term was not found');
  if(teacherId){
   const teacher=await this.prisma.teacher.findUnique({where:{id:teacherId},select:{id:true,status:true}});
   if(!teacher)throw new BadRequestException('Teacher was not found');
   if(teacher.status!=='ACTIVE')throw new ConflictException('Inactive teachers cannot be assigned to offerings');
  }
 }
 private async teacherHasOffering(userId:string,offeringId:string){return !!(await this.prisma.courseOffering.findFirst({where:{id:offeringId,teacher:{userId}},select:{id:true}}));}
 private async assertOffering(actor:AuthUser,offeringId:string,studentId:string){const enrolled=await this.prisma.enrollment.findFirst({where:{offeringId,studentId,status:'ENROLLED'},select:{id:true}});if(!enrolled)throw new ConflictException('Student is not actively enrolled in this offering');if(actor.role==='TEACHER'&&!await this.teacherHasOffering(actor.id,offeringId))throw new ForbiddenException('Offering is not assigned to this teacher');}
}
