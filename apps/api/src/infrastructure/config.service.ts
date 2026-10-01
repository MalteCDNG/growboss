import { Injectable } from '@nestjs/common';
import { loadConfig } from '@growboss/config';

@Injectable()
export class ConfigService {
  readonly value = loadConfig();
}
