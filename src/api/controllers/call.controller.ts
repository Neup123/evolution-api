import { NativeVoiceCommandDto, NativeVoiceReceiveDto, OfferCallDto } from '@api/dto/call.dto';
import { InstanceDto } from '@api/dto/instance.dto';
import { WAMonitoringService } from '@api/services/monitor.service';
import { BadRequestException } from '@exceptions';

export class CallController {
  constructor(private readonly waMonitor: WAMonitoringService) {}

  public async offerCall({ instanceName }: InstanceDto, data: OfferCallDto) {
    return await this.waMonitor.waInstances[instanceName].offerCall(data);
  }
  private nativeInstance(instanceName: string) {
    const instance = this.waMonitor.waInstances[instanceName];
    if (!instance || typeof instance.nativeVoiceControl !== 'function')
      throw new BadRequestException('Native voice requires a Baileys instance');
    return instance;
  }

  public async nativeVoiceControl({ instanceName }: InstanceDto, data: NativeVoiceCommandDto) {
    return this.nativeInstance(instanceName).nativeVoiceControl(data);
  }

  public async nativeVoiceReceive({ instanceName }: InstanceDto, data: NativeVoiceReceiveDto) {
    return this.nativeInstance(instanceName).nativeVoiceReceive(data);
  }
}
