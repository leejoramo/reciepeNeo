import { describe, expect, it } from 'bun:test'
import {
  formatScaledNumber,
  renderScaledMarkdown,
  scaleMeasurementText,
} from '@/modules/recipes/scalingRenderer'

describe('Recipe Scaling Renderer', () => {
  it('formats scaled numbers into kitchen-friendly fractions', () => {
    expect(formatScaledNumber(0.5)).toBe('1/2')
    expect(formatScaledNumber(1.25)).toBe('1 1/4')
    expect(formatScaledNumber(2.0)).toBe('2')
    expect(formatScaledNumber(0.333)).toBe('1/3')
  })

  it('scales single amounts and ranges while leaving non-scalable units untouched', () => {
    expect(scaleMeasurementText('600g', 0.5)).toBe('300g')
    expect(scaleMeasurementText('1/2 cup', 2)).toBe('1 cup')
    expect(scaleMeasurementText('2-3 tbsp', 2)).toBe('4-6 tbsp')
    expect(scaleMeasurementText('150°C', 2)).toBeNull()
    expect(scaleMeasurementText('40 minutes', 2)).toBeNull()
  })

  it('only scales measurements wrapped in italics/bold, skips bare time/temp units, and strips unsafe HTML', () => {
    const md =
      '- *600g* heavy cream (40% fat)\n- *200ml* milk (+*4tbsp* if needed)\n- Cook about *2* minutes\n- 200g plain text\n<script>alert(1)</script>'
    const html = renderScaledMarkdown(md, 2)

    expect(html).toContain('1200g')
    expect(html).toContain('400ml')
    expect(html).toContain('8tbsp')
    expect(html).toContain('<em>2</em> minutes')
    expect(html).not.toContain('4</em> minutes')
    expect(html).toContain('is-scaled')
    expect(html).toContain('200g plain text')
    expect(html).not.toContain('<script>')
  })
})
