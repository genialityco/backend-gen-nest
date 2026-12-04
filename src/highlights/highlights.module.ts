import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { HighlightsService } from './highlights.service';
import { HighlightsController } from './highlights.controller';
import { HighlightSchema } from './schemas/highlight.schema';
import { AssemblyAiService } from './transcription/assemblyai.service';
import { VideoSourceResolverService } from './transcription/video-source-resolver.service';
import { HighlightTranscriptionService } from './transcription/highlight-transcription.service';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: 'Highlight', schema: HighlightSchema }]),
  ],
  providers: [
    HighlightsService,
    AssemblyAiService,
    VideoSourceResolverService,
    HighlightTranscriptionService,
  ],
  controllers: [HighlightsController],
})
export class HighlightsModule {}
