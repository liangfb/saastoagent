import { BadRequestException } from '@nestjs/common';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe';
import { sendMessageSchema } from './dto/session.dto';

describe('sendMessage body validation', () => {
  const pipe = new ZodValidationPipe(sendMessageSchema);

  it('rejects whitespace-only content with 400', () => {
    expect(() => pipe.transform({ content: '   ' })).toThrow(BadRequestException);
  });

  it('rejects a missing content field', () => {
    expect(() => pipe.transform({})).toThrow(BadRequestException);
  });

  it('accepts and trims normal content', () => {
    expect(pipe.transform({ content: '  list orders  ' })).toEqual({ content: 'list orders' });
  });
});
